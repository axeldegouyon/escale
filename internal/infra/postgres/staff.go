package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/infra/postgres/queries"
)

// staffEmailKey is the unique constraint on staff_users.email.
const staffEmailKey = "staff_users_email_key"

// StaffRepository implements domain.StaffRepository with the staff_users
// table. Every method takes part in the transaction bound to ctx by
// UnitOfWork.WithinTx, when there is one.
type StaffRepository struct {
	pool *pgxpool.Pool
}

var _ domain.StaffRepository = (*StaffRepository)(nil)

// NewStaffRepository returns the staff accounts stored in pool's database.
func NewStaffRepository(pool *pgxpool.Pool) *StaffRepository {
	return &StaffRepository{pool: pool}
}

// queries returns the queries bound to ctx's transaction, or to the pool.
func (r *StaffRepository) queries(ctx context.Context) *queries.Queries {
	return queries.New(Conn(ctx, r.pool))
}

// Create adds staff.
//
// It returns an error wrapping domain.ErrConflict when another account has
// the same email, or the database error.
func (r *StaffRepository) Create(ctx context.Context, staff domain.StaffUser) error {
	id, err := parseID(string(staff.ID))
	if err != nil {
		return err
	}
	params := queries.InsertStaffParams{
		ID:       id,
		Email:    staff.Email,
		Name:     staff.Name,
		Role:     string(staff.Role),
		Language: string(staff.Language),
		Active:   staff.Active,
		Now:      staff.CreatedAt,
	}
	if staff.PasswordHash != "" {
		params.PasswordHash = &staff.PasswordHash
	}
	err = r.queries(ctx).InsertStaff(ctx, params)
	if isUniqueViolation(err, staffEmailKey) {
		return fmt.Errorf("create staff %s: the email is taken: %w", staff.ID, domain.ErrConflict)
	}
	if err != nil {
		return fmt.Errorf("create staff %s: %w", staff.ID, err)
	}
	return nil
}

// ByID returns the account id.
//
// It returns an error wrapping domain.ErrNotFound when there is none, or
// the database error.
func (r *StaffRepository) ByID(ctx context.Context, id domain.StaffID) (domain.StaffUser, error) {
	return r.byID(ctx, id, r.queries(ctx).StaffByID)
}

// ByIDForUpdate returns the account id, locked until the transaction bound
// to ctx ends.
//
// It returns an error wrapping domain.ErrNotFound when there is none, or
// the database error.
func (r *StaffRepository) ByIDForUpdate(ctx context.Context, id domain.StaffID) (domain.StaffUser, error) {
	return r.byID(ctx, id, r.queries(ctx).StaffByIDForUpdate)
}

// byID returns the account id, read by query.
//
// query is StaffByID or StaffByIDForUpdate. It returns an error wrapping
// domain.ErrNotFound when there is none, or the database error.
func (r *StaffRepository) byID(ctx context.Context, id domain.StaffID, query func(context.Context, uuid.UUID) (queries.StaffUser, error)) (domain.StaffUser, error) {
	key, err := uuid.Parse(string(id))
	if err != nil {
		return domain.StaffUser{}, fmt.Errorf("staff %q: %w", id, domain.ErrNotFound)
	}
	row, err := query(ctx, key)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.StaffUser{}, fmt.Errorf("staff %s: %w", id, domain.ErrNotFound)
	}
	if err != nil {
		return domain.StaffUser{}, fmt.Errorf("read staff %s: %w", id, err)
	}
	return staffFromRow(row), nil
}

// ByEmail returns the account with a normalized email.
//
// It returns an error wrapping domain.ErrNotFound when there is none, or
// the database error. Neither error quotes the address.
func (r *StaffRepository) ByEmail(ctx context.Context, email string) (domain.StaffUser, error) {
	row, err := r.queries(ctx).StaffByEmail(ctx, email)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.StaffUser{}, fmt.Errorf("staff by email: %w", domain.ErrNotFound)
	}
	if err != nil {
		return domain.StaffUser{}, fmt.Errorf("read staff by email: %w", err)
	}
	return staffFromRow(row), nil
}

// staffCursor is the sort key of the staff list.
type staffCursor struct {
	ID uuid.UUID `json:"id"`
}

// List returns a page of the accounts, oldest first.
//
// It returns a *domain.ValidationError on the cursor when page.Cursor was
// not made by this list, or the database error.
func (r *StaffRepository) List(ctx context.Context, page domain.PageRequest) (domain.Page[domain.StaffUser], error) {
	var after staffCursor
	if page.Cursor != "" {
		if err := decodeCursor(page.Cursor, &after); err != nil {
			return domain.Page[domain.StaffUser]{}, err
		}
	}
	rows, err := r.queries(ctx).ListStaff(ctx, queries.ListStaffParams{
		After:    after.ID,
		RowLimit: int32(page.Limit + 1), //nolint:gosec // G115: the limit is at most domain.MaxPageLimit.
	})
	if err != nil {
		return domain.Page[domain.StaffUser]{}, fmt.Errorf("list staff: %w", err)
	}
	staff := make([]domain.StaffUser, len(rows))
	for i, row := range rows {
		staff[i] = staffFromRow(row)
	}
	return pageOf(staff, page.Limit, func(s domain.StaffUser) any {
		return staffCursor{ID: uuid.MustParse(string(s.ID))}
	})
}

// Update saves the name, role, language, active flag and UpdatedAt of staff.
//
// It returns an error wrapping domain.ErrNotFound when the account is gone,
// or the database error.
func (r *StaffRepository) Update(ctx context.Context, staff domain.StaffUser) error {
	id, err := parseID(string(staff.ID))
	if err != nil {
		return err
	}
	changed, err := r.queries(ctx).UpdateStaff(ctx, queries.UpdateStaffParams{
		ID:       id,
		Name:     staff.Name,
		Role:     string(staff.Role),
		Language: string(staff.Language),
		Active:   staff.Active,
		Now:      staff.UpdatedAt,
	})
	if err != nil {
		return fmt.Errorf("update staff %s: %w", staff.ID, err)
	}
	return found(changed, "staff", string(staff.ID))
}

// SetPassword saves a new password hash set at now and clears the failed
// sign-ins.
//
// It returns an error wrapping domain.ErrNotFound when the account is gone,
// or the database error.
func (r *StaffRepository) SetPassword(ctx context.Context, id domain.StaffID, hash string, now time.Time) error {
	key, err := parseID(string(id))
	if err != nil {
		return err
	}
	changed, err := r.queries(ctx).SetStaffPassword(ctx, queries.SetStaffPasswordParams{ID: key, PasswordHash: hash, Now: now})
	if err != nil {
		return fmt.Errorf("set the password of staff %s: %w", id, err)
	}
	return found(changed, "staff", string(id))
}

// CountLoginAttempt sets the failed sign-ins to failures and the wait to
// lockedUntil, only while the account counts expected failures and has no
// wait running at now.
//
// It returns false when the account changed in between, or the database
// error.
func (r *StaffRepository) CountLoginAttempt(ctx context.Context, id domain.StaffID, expected, failures int, lockedUntil, now time.Time) (bool, error) {
	key, err := parseID(string(id))
	if err != nil {
		return false, err
	}
	changed, err := r.queries(ctx).CountLoginAttempt(ctx, queries.CountLoginAttemptParams{
		ID:          key,
		Expected:    int32(expected), //nolint:gosec // G115: a count of sign-ins read from an integer column.
		Failures:    int32(failures), //nolint:gosec // G115: expected plus one.
		LockedUntil: optionalTime(lockedUntil),
		Now:         now,
	})
	if err != nil {
		return false, fmt.Errorf("count a sign-in attempt of staff %s: %w", id, err)
	}
	return changed == 1, nil
}

// RecordLogin clears the failed sign-ins and the wait, and records a
// successful sign-in at now.
//
// It returns the database error.
func (r *StaffRepository) RecordLogin(ctx context.Context, id domain.StaffID, now time.Time) error {
	key, err := parseID(string(id))
	if err != nil {
		return err
	}
	if err := r.queries(ctx).RecordLogin(ctx, queries.RecordLoginParams{ID: key, Now: now}); err != nil {
		return fmt.Errorf("record a sign-in of staff %s: %w", id, err)
	}
	return nil
}

// CountLoginAdmins counts the active administrators who have a password,
// locking their accounts until the transaction bound to ctx ends.
//
// It returns the count, or the database error.
func (r *StaffRepository) CountLoginAdmins(ctx context.Context) (int, error) {
	count, err := r.queries(ctx).CountLoginAdmins(ctx)
	if err != nil {
		return 0, fmt.Errorf("count the administrators: %w", err)
	}
	return int(count), nil
}

// staffFromRow converts a row of staff_users.
func staffFromRow(row queries.StaffUser) domain.StaffUser {
	staff := domain.StaffUser{
		ID:                domain.StaffID(row.ID.String()),
		Email:             row.Email,
		Name:              row.Name,
		Role:              domain.Role(row.Role),
		Language:          domain.Language(row.Language),
		Active:            row.Active,
		FailedLogins:      int(row.FailedLogins),
		LockedUntil:       timeOrZero(row.LockedUntil),
		PasswordChangedAt: timeOrZero(row.PasswordChangedAt),
		LastLoginAt:       timeOrZero(row.LastLoginAt),
		CreatedAt:         row.CreatedAt.UTC(),
		UpdatedAt:         row.UpdatedAt.UTC(),
	}
	if row.PasswordHash != nil {
		staff.PasswordHash = *row.PasswordHash
	}
	return staff
}

// parseID reads an ID the application made.
//
// It returns an error wrapping domain.ErrNotFound when id is not a UUID, so
// no row can match it.
func parseID(id string) (uuid.UUID, error) {
	key, err := uuid.Parse(id)
	if err != nil {
		return uuid.UUID{}, fmt.Errorf("ID %q: %w", id, domain.ErrNotFound)
	}
	return key, nil
}

// found returns nil when a statement changed a row, and an error wrapping
// domain.ErrNotFound naming the entity when it changed none.
func found(rows int64, entity, id string) error {
	if rows == 0 {
		return fmt.Errorf("%s %s: %w", entity, id, domain.ErrNotFound)
	}
	return nil
}

// isUniqueViolation reports whether err violates the unique constraint or
// index named constraint.
func isUniqueViolation(err error, constraint string) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == uniqueViolation && pgErr.ConstraintName == constraint
}

// optionalTime returns nil for the zero time, and a pointer to t otherwise.
func optionalTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

// timeOrZero returns *t in UTC, or the zero time when t is nil.
func timeOrZero(t *time.Time) time.Time {
	if t == nil {
		return time.Time{}
	}
	return t.UTC()
}
