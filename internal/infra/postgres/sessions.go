package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/infra/postgres/queries"
)

// SessionRepository implements domain.SessionRepository with the sessions
// table. Every method takes part in the transaction bound to ctx by
// UnitOfWork.WithinTx, when there is one.
type SessionRepository struct {
	pool *pgxpool.Pool
}

var _ domain.SessionRepository = (*SessionRepository)(nil)

// NewSessionRepository returns the sessions stored in pool's database.
func NewSessionRepository(pool *pgxpool.Pool) *SessionRepository {
	return &SessionRepository{pool: pool}
}

// queries returns the queries bound to ctx's transaction, or to the pool.
func (r *SessionRepository) queries(ctx context.Context) *queries.Queries {
	return queries.New(Conn(ctx, r.pool))
}

// Create adds session.
//
// It returns the database error.
func (r *SessionRepository) Create(ctx context.Context, session domain.Session) error {
	id, err := parseID(string(session.ID))
	if err != nil {
		return err
	}
	staffID, err := parseID(string(session.StaffID))
	if err != nil {
		return err
	}
	family, err := parseID(string(session.Family))
	if err != nil {
		return err
	}
	err = r.queries(ctx).InsertSession(ctx, queries.InsertSessionParams{
		ID:               id,
		StaffID:          staffID,
		RefreshTokenHash: session.RefreshTokenHash,
		FamilyID:         family,
		SignedInAt:       session.SignedInAt,
		ExpiresAt:        session.ExpiresAt,
		Now:              session.CreatedAt,
	})
	if err != nil {
		return fmt.Errorf("create session %s: %w", session.ID, err)
	}
	return nil
}

// ByRefreshTokenHash returns the session of a refresh token, locked until
// the transaction bound to ctx ends.
//
// It returns an error wrapping domain.ErrNotFound when there is none, or
// the database error.
func (r *SessionRepository) ByRefreshTokenHash(ctx context.Context, hash []byte) (domain.Session, error) {
	row, err := r.queries(ctx).SessionByRefreshTokenHash(ctx, hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Session{}, fmt.Errorf("session by refresh token: %w", domain.ErrNotFound)
	}
	if err != nil {
		return domain.Session{}, fmt.Errorf("read session by refresh token: %w", err)
	}
	return domain.Session{
		ID:               domain.SessionID(row.ID.String()),
		StaffID:          domain.StaffID(row.StaffID.String()),
		Family:           domain.SessionFamilyID(row.FamilyID.String()),
		RefreshTokenHash: row.RefreshTokenHash,
		SignedInAt:       row.SignedInAt.UTC(),
		ExpiresAt:        row.ExpiresAt.UTC(),
		ReplacedAt:       timeOrZero(row.ReplacedAt),
		RevokedAt:        timeOrZero(row.RevokedAt),
		CreatedAt:        row.CreatedAt.UTC(),
	}, nil
}

// Replace records that a refresh replaced one session at now, keeping its
// first revocation and replacement times.
//
// It returns the database error.
func (r *SessionRepository) Replace(ctx context.Context, id domain.SessionID, now time.Time) error {
	key, err := parseID(string(id))
	if err != nil {
		return err
	}
	if err := r.queries(ctx).ReplaceSession(ctx, queries.ReplaceSessionParams{ID: key, Now: now}); err != nil {
		return fmt.Errorf("replace session %s: %w", id, err)
	}
	return nil
}

// RevokeFamily revokes, at now, every live session of a sign-in.
//
// It returns the database error.
func (r *SessionRepository) RevokeFamily(ctx context.Context, family domain.SessionFamilyID, now time.Time) error {
	key, err := uuid.Parse(string(family))
	if err != nil {
		// No session belongs to a family that is not a UUID.
		return nil
	}
	if err := r.queries(ctx).RevokeSessionFamily(ctx, queries.RevokeSessionFamilyParams{FamilyID: key, Now: now}); err != nil {
		return fmt.Errorf("revoke session family %s: %w", family, err)
	}
	return nil
}

// RevokeAllForStaff revokes, at now, every live session of a staff member.
//
// It returns the database error.
func (r *SessionRepository) RevokeAllForStaff(ctx context.Context, id domain.StaffID, now time.Time) error {
	key, err := parseID(string(id))
	if err != nil {
		return err
	}
	if err := r.queries(ctx).RevokeStaffSessions(ctx, queries.RevokeStaffSessionsParams{StaffID: key, Now: now}); err != nil {
		return fmt.Errorf("revoke the sessions of staff %s: %w", id, err)
	}
	return nil
}

// DeleteExpiredForStaff removes the sessions of a staff member that expired
// before now.
//
// It returns the database error.
func (r *SessionRepository) DeleteExpiredForStaff(ctx context.Context, id domain.StaffID, now time.Time) error {
	key, err := parseID(string(id))
	if err != nil {
		return err
	}
	if err := r.queries(ctx).DeleteExpiredStaffSessions(ctx, queries.DeleteExpiredStaffSessionsParams{StaffID: key, Now: now}); err != nil {
		return fmt.Errorf("delete the expired sessions of staff %s: %w", id, err)
	}
	return nil
}

// LiveStaffRole returns the current role of an active staff member whose
// sign-in family has a live session at now.
//
// It returns an error wrapping domain.ErrNotFound when there is none, or
// the database error.
func (r *SessionRepository) LiveStaffRole(ctx context.Context, id domain.StaffID, family domain.SessionFamilyID, now time.Time) (domain.Role, error) {
	staffKey, errStaff := uuid.Parse(string(id))
	familyKey, errFamily := uuid.Parse(string(family))
	if errStaff != nil || errFamily != nil {
		return "", fmt.Errorf("live session of staff %q: %w", id, domain.ErrNotFound)
	}
	role, err := r.queries(ctx).LiveStaffRole(ctx, queries.LiveStaffRoleParams{StaffID: staffKey, FamilyID: familyKey, Now: now})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", fmt.Errorf("live session of staff %s: %w", id, domain.ErrNotFound)
	}
	if err != nil {
		return "", fmt.Errorf("check the session of staff %s: %w", id, err)
	}
	return domain.Role(role), nil
}

// OneTimeTokenRepository implements domain.OneTimeTokenRepository with the
// one_time_tokens table. Every method takes part in the transaction bound
// to ctx by UnitOfWork.WithinTx, when there is one.
type OneTimeTokenRepository struct {
	pool *pgxpool.Pool
}

var _ domain.OneTimeTokenRepository = (*OneTimeTokenRepository)(nil)

// NewOneTimeTokenRepository returns the single-use links stored in pool's
// database.
func NewOneTimeTokenRepository(pool *pgxpool.Pool) *OneTimeTokenRepository {
	return &OneTimeTokenRepository{pool: pool}
}

// queries returns the queries bound to ctx's transaction, or to the pool.
func (r *OneTimeTokenRepository) queries(ctx context.Context) *queries.Queries {
	return queries.New(Conn(ctx, r.pool))
}

// Create adds token.
//
// It returns the database error.
func (r *OneTimeTokenRepository) Create(ctx context.Context, token domain.OneTimeToken) error {
	id, err := parseID(string(token.ID))
	if err != nil {
		return err
	}
	staffID, err := parseID(string(token.StaffID))
	if err != nil {
		return err
	}
	err = r.queries(ctx).InsertOneTimeToken(ctx, queries.InsertOneTimeTokenParams{
		ID:        id,
		Purpose:   string(token.Purpose),
		TokenHash: token.TokenHash,
		StaffID:   staffID,
		ExpiresAt: token.ExpiresAt,
		Now:       token.CreatedAt,
	})
	if err != nil {
		return fmt.Errorf("create one-time token %s: %w", token.ID, err)
	}
	return nil
}

// ByHash returns the link with a token hash, locked until the transaction
// bound to ctx ends.
//
// It returns an error wrapping domain.ErrNotFound when there is none, or
// the database error.
func (r *OneTimeTokenRepository) ByHash(ctx context.Context, hash []byte) (domain.OneTimeToken, error) {
	row, err := r.queries(ctx).OneTimeTokenByHash(ctx, hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.OneTimeToken{}, fmt.Errorf("one-time token by hash: %w", domain.ErrNotFound)
	}
	if err != nil {
		return domain.OneTimeToken{}, fmt.Errorf("read one-time token by hash: %w", err)
	}
	return domain.OneTimeToken{
		ID:        domain.OneTimeTokenID(row.ID.String()),
		Purpose:   domain.TokenPurpose(row.Purpose),
		TokenHash: row.TokenHash,
		StaffID:   domain.StaffID(row.StaffID.String()),
		ExpiresAt: row.ExpiresAt.UTC(),
		UsedAt:    timeOrZero(row.UsedAt),
		CreatedAt: row.CreatedAt.UTC(),
	}, nil
}

// MarkUsed records that a link was used at now.
//
// It returns the database error.
func (r *OneTimeTokenRepository) MarkUsed(ctx context.Context, id domain.OneTimeTokenID, now time.Time) error {
	key, err := parseID(string(id))
	if err != nil {
		return err
	}
	if err := r.queries(ctx).MarkOneTimeTokenUsed(ctx, queries.MarkOneTimeTokenUsedParams{ID: key, Now: now}); err != nil {
		return fmt.Errorf("mark one-time token %s used: %w", id, err)
	}
	return nil
}

// DeleteUnusedByPurpose removes every link of purpose not used yet.
//
// It returns the database error.
func (r *OneTimeTokenRepository) DeleteUnusedByPurpose(ctx context.Context, purpose domain.TokenPurpose) error {
	if err := r.queries(ctx).DeleteUnusedTokensByPurpose(ctx, string(purpose)); err != nil {
		return fmt.Errorf("delete the unused %s links: %w", purpose, err)
	}
	return nil
}

// DeleteUnusedForStaff removes the links of a staff member not used yet.
//
// It returns the database error.
func (r *OneTimeTokenRepository) DeleteUnusedForStaff(ctx context.Context, id domain.StaffID) error {
	key, err := parseID(string(id))
	if err != nil {
		return err
	}
	if err := r.queries(ctx).DeleteUnusedStaffTokens(ctx, key); err != nil {
		return fmt.Errorf("delete the unused links of staff %s: %w", id, err)
	}
	return nil
}
