package identity

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/testutil/fakeclock"
)

// store is an in-memory implementation of the staff, session and link
// repositories. It is safe for concurrent use.
type store struct {
	mu       sync.Mutex
	staff    map[domain.StaffID]domain.StaffUser
	sessions map[domain.SessionID]domain.Session
	links    map[domain.OneTimeTokenID]domain.OneTimeToken
	// countConflicts makes the next CountLoginAttempt calls report a
	// concurrent change, as many times as it says.
	countConflicts int
}

// newStore returns an empty in-memory store.
func newStore() *store {
	return &store{
		staff:    map[domain.StaffID]domain.StaffUser{},
		sessions: map[domain.SessionID]domain.Session{},
		links:    map[domain.OneTimeTokenID]domain.OneTimeToken{},
	}
}

// staffRepo, sessionRepo and linkRepo give the store's three repository
// interfaces, whose method names overlap.
type (
	staffRepo   struct{ *store }
	sessionRepo struct{ *store }
	linkRepo    struct{ *store }
)

// Create stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) Create(_ context.Context, staff domain.StaffUser) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, other := range r.staff {
		if other.Email == staff.Email {
			return fmt.Errorf("email taken: %w", domain.ErrConflict)
		}
	}
	r.staff[staff.ID] = staff
	return nil
}

// ByID stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) ByID(_ context.Context, id domain.StaffID) (domain.StaffUser, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	staff, ok := r.staff[id]
	if !ok {
		return domain.StaffUser{}, domain.ErrNotFound
	}
	return staff, nil
}

// ByIDForUpdate stands in for the method of the same name of the port, on
// the fake's state; the fakes have no transactions, so it locks nothing.
func (r staffRepo) ByIDForUpdate(ctx context.Context, id domain.StaffID) (domain.StaffUser, error) {
	return r.ByID(ctx, id)
}

// ByEmail stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) ByEmail(_ context.Context, email string) (domain.StaffUser, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, staff := range r.staff {
		if staff.Email == email {
			return staff, nil
		}
	}
	return domain.StaffUser{}, domain.ErrNotFound
}

// List stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) List(_ context.Context, page domain.PageRequest) (domain.Page[domain.StaffUser], error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var all []domain.StaffUser
	for _, staff := range r.staff {
		if string(staff.ID) > string(page.Cursor) {
			all = append(all, staff)
		}
	}
	slices.SortFunc(all, func(a, b domain.StaffUser) int { return strings.Compare(string(a.ID), string(b.ID)) })
	if len(all) > page.Limit {
		return domain.Page[domain.StaffUser]{Items: all[:page.Limit], Next: domain.Cursor(all[page.Limit-1].ID)}, nil
	}
	return domain.Page[domain.StaffUser]{Items: all}, nil
}

// Update stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) Update(_ context.Context, staff domain.StaffUser) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	stored, ok := r.staff[staff.ID]
	if !ok {
		return domain.ErrNotFound
	}
	stored.Name, stored.Role, stored.Language, stored.Active, stored.UpdatedAt = staff.Name, staff.Role, staff.Language, staff.Active, staff.UpdatedAt
	r.staff[staff.ID] = stored
	return nil
}

// SetPassword stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) SetPassword(_ context.Context, id domain.StaffID, hash string, now time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	staff, ok := r.staff[id]
	if !ok {
		return domain.ErrNotFound
	}
	staff.PasswordHash, staff.PasswordChangedAt, staff.FailedLogins, staff.LockedUntil = hash, now, 0, time.Time{}
	r.staff[id] = staff
	return nil
}

// CountLoginAttempt stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) CountLoginAttempt(_ context.Context, id domain.StaffID, expected, failures int, lockedUntil, now time.Time) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.countConflicts > 0 {
		r.countConflicts--
		return false, nil
	}
	staff := r.staff[id]
	if staff.FailedLogins != expected || staff.LockedUntil.After(now) {
		return false, nil
	}
	staff.FailedLogins, staff.LockedUntil = failures, lockedUntil
	r.staff[id] = staff
	return true, nil
}

// RecordLogin stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) RecordLogin(_ context.Context, id domain.StaffID, now time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	staff := r.staff[id]
	staff.FailedLogins, staff.LockedUntil, staff.LastLoginAt = 0, time.Time{}, now
	r.staff[id] = staff
	return nil
}

// CountLoginAdmins stands in for the method of the same name of the port, on the fake's state.
func (r staffRepo) CountLoginAdmins(context.Context) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	count := 0
	for _, staff := range r.staff {
		if staff.Role == domain.RoleAdmin && staff.CanSignIn() {
			count++
		}
	}
	return count, nil
}

// Create stands in for the method of the same name of the port, on the fake's state.
func (r sessionRepo) Create(_ context.Context, session domain.Session) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sessions[session.ID] = session
	return nil
}

// ByRefreshTokenHash stands in for the method of the same name of the port, on the fake's state.
func (r sessionRepo) ByRefreshTokenHash(_ context.Context, hash []byte) (domain.Session, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, session := range r.sessions {
		if bytes.Equal(session.RefreshTokenHash, hash) {
			return session, nil
		}
	}
	return domain.Session{}, domain.ErrNotFound
}

// Replace stands in for the method of the same name of the port, on the fake's state.
func (r sessionRepo) Replace(_ context.Context, id domain.SessionID, now time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	session := r.sessions[id]
	if session.RevokedAt.IsZero() {
		session.RevokedAt = now
	}
	if session.ReplacedAt.IsZero() {
		session.ReplacedAt = now
	}
	r.sessions[id] = session
	return nil
}

// revokeWhere revokes at now the live sessions match selects.
func (s *store) revokeWhere(now time.Time, match func(domain.Session) bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, session := range s.sessions {
		if match(session) && session.RevokedAt.IsZero() {
			session.RevokedAt = now
			s.sessions[id] = session
		}
	}
}

// RevokeFamily stands in for the method of the same name of the port, on the fake's state.
func (r sessionRepo) RevokeFamily(_ context.Context, family domain.SessionFamilyID, now time.Time) error {
	r.revokeWhere(now, func(s domain.Session) bool { return s.Family == family })
	return nil
}

// RevokeAllForStaff stands in for the method of the same name of the port, on the fake's state.
func (r sessionRepo) RevokeAllForStaff(_ context.Context, id domain.StaffID, now time.Time) error {
	r.revokeWhere(now, func(s domain.Session) bool { return s.StaffID == id })
	return nil
}

// DeleteExpiredForStaff stands in for the method of the same name of the port, on the fake's state.
func (r sessionRepo) DeleteExpiredForStaff(_ context.Context, id domain.StaffID, now time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for key, session := range r.sessions {
		if session.StaffID == id && session.ExpiresAt.Before(now) {
			delete(r.sessions, key)
		}
	}
	return nil
}

// LiveStaffRole stands in for the method of the same name of the port, on the fake's state.
func (r sessionRepo) LiveStaffRole(_ context.Context, id domain.StaffID, family domain.SessionFamilyID, now time.Time) (domain.Role, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	staff, ok := r.staff[id]
	if !ok || !staff.Active {
		return "", domain.ErrNotFound
	}
	for _, session := range r.sessions {
		if session.StaffID == id && session.Family == family && session.RevokedAt.IsZero() && session.ExpiresAt.After(now) {
			return staff.Role, nil
		}
	}
	return "", domain.ErrNotFound
}

// Create stands in for the method of the same name of the port, on the fake's state.
func (r linkRepo) Create(_ context.Context, link domain.OneTimeToken) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.links[link.ID] = link
	return nil
}

// ByHash stands in for the method of the same name of the port, on the fake's state.
func (r linkRepo) ByHash(_ context.Context, hash []byte) (domain.OneTimeToken, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, link := range r.links {
		if bytes.Equal(link.TokenHash, hash) {
			return link, nil
		}
	}
	return domain.OneTimeToken{}, domain.ErrNotFound
}

// MarkUsed stands in for the method of the same name of the port, on the fake's state.
func (r linkRepo) MarkUsed(_ context.Context, id domain.OneTimeTokenID, now time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	link := r.links[id]
	link.UsedAt = now
	r.links[id] = link
	return nil
}

// DeleteUnusedForStaff stands in for the method of the same name of the port, on the fake's state.
func (r linkRepo) DeleteUnusedForStaff(_ context.Context, id domain.StaffID) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for key, link := range r.links {
		if link.StaffID == id && link.UsedAt.IsZero() {
			delete(r.links, key)
		}
	}
	return nil
}

// DeleteUnusedByPurpose stands in for the method of the same name of the port, on the fake's state.
func (r linkRepo) DeleteUnusedByPurpose(_ context.Context, purpose domain.TokenPurpose) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for key, link := range r.links {
		if link.Purpose == purpose && link.UsedAt.IsZero() {
			delete(r.links, key)
		}
	}
	return nil
}

// unit runs fn without a transaction: the fakes apply each change at once.
type unit struct{}

// WithinTx stands in for the method of the same name of the port, on the fake's state.
func (unit) WithinTx(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}

// hasher is a PasswordHasher whose hash is the password with a prefix. It
// counts the checks made without a hash, which stand in for unknown accounts.
type hasher struct {
	mu         sync.Mutex
	dummyCalls int
	// duringVerify, when set, runs during the next check of a real hash,
	// as a change another request commits meanwhile.
	duringVerify func()
}

// Hash stands in for the method of the same name of the port, on the fake's state.
func (*hasher) Hash(_ context.Context, password string) (string, error) {
	return "hash:" + password, nil
}

// Verify stands in for the method of the same name of the port, on the fake's state.
func (h *hasher) Verify(_ context.Context, encoded, password string) (bool, error) {
	if encoded == "" {
		h.mu.Lock()
		h.dummyCalls++
		h.mu.Unlock()
		return false, nil
	}
	h.mu.Lock()
	during := h.duringVerify
	h.duringVerify = nil
	h.mu.Unlock()
	if during != nil {
		during()
	}
	return encoded == "hash:"+password, nil
}

// accessTokens is an AccessTokens whose token is the claims in plain text.
type accessTokens struct{}

// Issue stands in for the method of the same name of the port, on the fake's state.
func (accessTokens) Issue(c domain.AccessClaims) (string, error) {
	return fmt.Sprintf("%s|%s|%s|%d", c.Audience, c.Subject, c.Family, c.ExpiresAt.Unix()), nil
}

// Verify stands in for the method of the same name of the port, on the fake's state.
func (accessTokens) Verify(token string, audience domain.Audience, now time.Time) (domain.AccessClaims, error) {
	var c domain.AccessClaims
	var expires int64
	parts := strings.Split(token, "|")
	if len(parts) != 4 || parts[0] != string(audience) {
		return c, domain.ErrUnauthenticated
	}
	if _, err := fmt.Sscan(parts[3], &expires); err != nil || !time.Unix(expires, 0).After(now) {
		return c, domain.ErrUnauthenticated
	}
	return domain.AccessClaims{Audience: audience, Subject: parts[1], Family: domain.SessionFamilyID(parts[2]), ExpiresAt: time.Unix(expires, 0)}, nil
}

// fixture is the two services on one store, with a clock the test moves.
type fixture struct {
	store  *store
	hasher *hasher
	clock  *fakeclock.Clock
	logs   *bytes.Buffer
	auth   *AuthService
	staff  *StaffService
}

// newFixture returns services on an empty in-memory store, with a fake clock.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{
		store:  newStore(),
		hasher: &hasher{},
		clock:  fakeclock.New(time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)),
		logs:   &bytes.Buffer{},
	}
	logger := slog.New(slog.NewJSONHandler(f.logs, nil))
	f.auth = NewAuthService(AuthDependencies{
		Staff: staffRepo{f.store}, Sessions: sessionRepo{f.store}, Hasher: f.hasher,
		Tokens: accessTokens{}, Unit: unit{}, Clock: f.clock, Logger: logger,
	})
	f.staff = NewStaffService(StaffDependencies{
		Staff: staffRepo{f.store}, Sessions: sessionRepo{f.store}, Links: linkRepo{f.store},
		Hasher: f.hasher, Unit: unit{}, Clock: f.clock,
	})
	return f
}

// password is the password of the members the fixture adds.
const password = "correct horse battery"

// addStaff adds an active member who can sign in, and returns their ID.
func (f *fixture) addStaff(t *testing.T, email string, role domain.Role) domain.StaffID {
	t.Helper()
	id, _ := newID()
	staff := domain.StaffUser{
		ID: domain.StaffID(id), Email: email, Name: "Member", Role: role, Language: "en",
		PasswordHash: "hash:" + password, Active: true, CreatedAt: f.clock.Now(),
	}
	if err := (staffRepo{f.store}).Create(context.Background(), staff); err != nil {
		t.Fatalf("add staff: %v", err)
	}
	return staff.ID
}

// signIn signs a member in and returns their tokens and principal.
func (f *fixture) signIn(t *testing.T, email string) (Tokens, domain.StaffPrincipal) {
	t.Helper()
	tokens, err := f.auth.LogIn(context.Background(), email, password)
	if err != nil {
		t.Fatalf("LogIn(%s) error = %v", email, err)
	}
	principal, err := f.auth.Authenticate(context.Background(), tokens.AccessToken)
	if err != nil {
		t.Fatalf("Authenticate() error = %v", err)
	}
	return tokens, principal
}
