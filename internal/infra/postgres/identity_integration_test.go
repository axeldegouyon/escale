//go:build integration

package postgres

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

// identityNow is the time of the identity tests.
var identityNow = time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)

// identityRepos are the identity repositories on one new, migrated database.
type identityRepos struct {
	pool     *pgxpool.Pool
	staff    *StaffRepository
	sessions *SessionRepository
	links    *OneTimeTokenRepository
	unit     *UnitOfWork
}

// newIdentityRepos returns the identity repositories on a new, migrated database.
func newIdentityRepos(t *testing.T) identityRepos {
	t.Helper()
	pool := migratedPool(t, pgtest.NewDatabase(t))
	return identityRepos{
		pool:     pool,
		staff:    NewStaffRepository(pool),
		sessions: NewSessionRepository(pool),
		links:    NewOneTimeTokenRepository(pool),
		unit:     NewUnitOfWork(pool),
	}
}

// newStaff returns an active member who can sign in, with a new ID.
func newStaff(email string, role domain.Role) domain.StaffUser {
	return domain.StaffUser{
		ID: domain.StaffID(uuid.Must(uuid.NewV7()).String()), Email: email, Name: "Member", Role: role,
		Language: "en", PasswordHash: "$argon2id$hash", Active: true, CreatedAt: identityNow, UpdatedAt: identityNow,
	}
}

// mustCreateStaff stores staff, failing t on error.
func (r identityRepos) mustCreateStaff(t *testing.T, staff domain.StaffUser) domain.StaffUser {
	t.Helper()
	if err := r.staff.Create(context.Background(), staff); err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	return staff
}

func TestStaffRepositoryStoresAccounts(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAdmin))
	pending := newStaff("noa@example.com", domain.RoleAgent)
	pending.PasswordHash = ""
	r.mustCreateStaff(t, pending)

	got, err := r.staff.ByID(ctx, staff.ID)
	if err != nil || got != staff {
		t.Errorf("ByID() = %+v, %v, want %+v", got, err, staff)
	}
	if got, err := r.staff.ByEmail(ctx, "noa@example.com"); err != nil || got.ID != pending.ID || got.PasswordHash != "" {
		t.Errorf("ByEmail() = %+v, %v, want the pending account", got, err)
	}
	for name, call := range map[string]func() error{
		"ByID":        func() error { _, err := r.staff.ByID(ctx, domain.StaffID(uuid.NewString())); return err },
		"ByID(bad)":   func() error { _, err := r.staff.ByID(ctx, "not a uuid"); return err },
		"ByEmail":     func() error { _, err := r.staff.ByEmail(ctx, "nobody@example.com"); return err },
		"Update":      func() error { return r.staff.Update(ctx, newStaff("x@example.com", domain.RoleAgent)) },
		"SetPassword": func() error { return r.staff.SetPassword(ctx, domain.StaffID(uuid.NewString()), "h", identityNow) },
	} {
		if err := call(); !errors.Is(err, domain.ErrNotFound) {
			t.Errorf("%s(unknown) error = %v, want ErrNotFound", name, err)
		}
	}

	twin := newStaff("ana@example.com", domain.RoleAgent)
	if err := r.staff.Create(ctx, twin); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("Create(taken email) error = %v, want ErrConflict", err)
	}
}

// The database refuses what the application would never write, as the last
// line of defense (docs/database.md).
func TestStaffTableRefusesInvalidRows(t *testing.T) {
	r := newIdentityRepos(t)
	tests := map[string]func(*domain.StaffUser){
		"uppercase email": func(s *domain.StaffUser) { s.Email = "Ana@example.com" },
		"not an email":    func(s *domain.StaffUser) { s.Email = "ana" },
		"empty name":      func(s *domain.StaffUser) { s.Name = "" },
		"unknown role":    func(s *domain.StaffUser) { s.Role = "owner" },
		"bad language":    func(s *domain.StaffUser) { s.Language = "eng" },
	}
	for name, change := range tests {
		staff := newStaff("ana@example.com", domain.RoleAgent)
		change(&staff)
		if err := r.staff.Create(context.Background(), staff); err == nil || errors.Is(err, domain.ErrConflict) {
			t.Errorf("Create(%s) error = %v, want a check violation", name, err)
		}
	}
}

func TestStaffRepositoryUpdatesAccounts(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))
	later := identityNow.Add(time.Hour)

	staff.Name, staff.Role, staff.Language, staff.Active, staff.UpdatedAt = "Ana M.", domain.RoleAdmin, "fr", false, later
	if err := r.staff.Update(ctx, staff); err != nil {
		t.Fatalf("Update() error = %v", err)
	}
	if _, err := r.staff.CountLoginAttempt(ctx, staff.ID, 0, 1, time.Time{}, later); err != nil {
		t.Fatalf("CountLoginAttempt() error = %v", err)
	}
	if err := r.staff.SetPassword(ctx, staff.ID, "$argon2id$new", later); err != nil {
		t.Fatalf("SetPassword() error = %v", err)
	}
	got, _ := r.staff.ByID(ctx, staff.ID)
	if got.Name != "Ana M." || got.Role != domain.RoleAdmin || got.Language != "fr" || got.Active ||
		got.PasswordHash != "$argon2id$new" || !got.PasswordChangedAt.Equal(later) || got.FailedLogins != 0 {
		t.Errorf("account = %+v, want the changes and the failed sign-ins cleared", got)
	}

	if err := r.staff.RecordLogin(ctx, staff.ID, later); err != nil {
		t.Fatalf("RecordLogin() error = %v", err)
	}
	if got, _ := r.staff.ByID(ctx, staff.ID); !got.LastLoginAt.Equal(later) {
		t.Errorf("last login = %v, want %v", got.LastLoginAt, later)
	}
}

func TestStaffRepositoryListsPages(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	var ids []domain.StaffID
	for _, email := range []string{"a@example.com", "b@example.com", "c@example.com"} {
		ids = append(ids, r.mustCreateStaff(t, newStaff(email, domain.RoleAgent)).ID)
	}

	first, err := r.staff.List(ctx, domain.PageRequest{Limit: 2})
	if err != nil || len(first.Items) != 2 || first.Next == "" || first.Items[0].ID != ids[0] {
		t.Fatalf("List() = %+v, %v, want the two oldest and a cursor", first, err)
	}
	second, err := r.staff.List(ctx, domain.PageRequest{Cursor: first.Next, Limit: 2})
	if err != nil || len(second.Items) != 1 || second.Next != "" || second.Items[0].ID != ids[2] {
		t.Errorf("List(next) = %+v, %v, want the newest and no cursor", second, err)
	}
	var validation *domain.ValidationError
	if _, err := r.staff.List(ctx, domain.PageRequest{Cursor: "forged", Limit: 2}); !errors.As(err, &validation) {
		t.Errorf("List(forged cursor) error = %v, want a validation error", err)
	}
}

// US-08: attempts sent together count one by one, so a burst cannot slip
// past the wait.
func TestCountLoginAttemptCountsConcurrentAttemptsOnce(t *testing.T) {
	r := newIdentityRepos(t)
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))

	var counted atomic.Int32
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			ok, err := r.staff.CountLoginAttempt(context.Background(), staff.ID, 0, 1, time.Time{}, identityNow)
			if err != nil {
				t.Errorf("CountLoginAttempt() error = %v", err)
			}
			if ok {
				counted.Add(1)
			}
		})
	}
	wg.Wait()
	if counted.Load() != 1 {
		t.Errorf("%d attempts counted from the same reading, want 1", counted.Load())
	}

	// No attempt is counted while the account waits.
	lockedUntil := identityNow.Add(time.Minute)
	if ok, _ := r.staff.CountLoginAttempt(context.Background(), staff.ID, 1, 5, lockedUntil, identityNow); !ok {
		t.Fatal("CountLoginAttempt() did not set the wait")
	}
	if ok, _ := r.staff.CountLoginAttempt(context.Background(), staff.ID, 5, 6, lockedUntil, identityNow.Add(time.Second)); ok {
		t.Error("CountLoginAttempt() counted an attempt during the wait")
	}
	if ok, _ := r.staff.CountLoginAttempt(context.Background(), staff.ID, 5, 6, time.Time{}, lockedUntil); !ok {
		t.Error("CountLoginAttempt() refused an attempt after the wait")
	}
}

// Two administrators who demote each other at the same time cannot leave
// none: the count locks the accounts it counts.
func TestCountLoginAdminsLocksTheCountedAccounts(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	first := r.mustCreateStaff(t, newStaff("a@example.com", domain.RoleAdmin))
	second := r.mustCreateStaff(t, newStaff("b@example.com", domain.RoleAdmin))
	pending := newStaff("c@example.com", domain.RoleAdmin)
	pending.PasswordHash = ""
	r.mustCreateStaff(t, pending)

	// demote demotes target when another administrator remains.
	demote := func(target domain.StaffUser, counted chan<- int, proceed <-chan struct{}) error {
		return r.unit.WithinTx(ctx, func(ctx context.Context) error {
			count, err := r.staff.CountLoginAdmins(ctx)
			if err != nil {
				return err
			}
			counted <- count
			<-proceed
			if count <= 1 {
				return errors.New("last administrator")
			}
			target.Role = domain.RoleAgent
			return r.staff.Update(ctx, target)
		})
	}

	firstCounted, secondCounted := make(chan int, 1), make(chan int, 1)
	proceed := make(chan struct{})
	results := make(chan error, 2)
	go func() { results <- demote(first, firstCounted, proceed) }()
	if count := <-firstCounted; count != 2 {
		t.Fatalf("first count = %d, want 2: the pending administrator cannot sign in", count)
	}
	go func() { results <- demote(second, secondCounted, closedChannel()) }()
	select {
	case count := <-secondCounted:
		t.Fatalf("the second count (%d) did not wait for the first transaction", count)
	case <-time.After(300 * time.Millisecond):
	}
	close(proceed)
	if count := <-secondCounted; count != 1 {
		t.Errorf("second count = %d, want 1 once the first demotion committed", count)
	}
	errs := []error{<-results, <-results}
	if (errs[0] == nil) == (errs[1] == nil) {
		t.Errorf("results = %v, want exactly one demotion", errs)
	}
	if count, _ := r.staff.CountLoginAdmins(ctx); count != 1 {
		t.Errorf("%d administrators left, want 1", count)
	}
}

// closedChannel returns a channel that never blocks a receive.
func closedChannel() <-chan struct{} {
	c := make(chan struct{})
	close(c)
	return c
}

// newSession returns a live session of staff in family, with a random hash.
func newSession(staff domain.StaffID, family domain.SessionFamilyID, token string) domain.Session {
	hash := sha256.Sum256([]byte(token))
	return domain.Session{
		ID: domain.SessionID(uuid.Must(uuid.NewV7()).String()), StaffID: staff, Family: family,
		RefreshTokenHash: hash[:], SignedInAt: identityNow, ExpiresAt: identityNow.Add(time.Hour), CreatedAt: identityNow,
	}
}

func TestSessionRepositoryRevokesSessions(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))
	family := domain.SessionFamilyID(uuid.NewString())
	other := domain.SessionFamilyID(uuid.NewString())
	current := newSession(staff.ID, family, "current")
	elsewhere := newSession(staff.ID, other, "elsewhere")
	for _, s := range []domain.Session{current, elsewhere} {
		if err := r.sessions.Create(ctx, s); err != nil {
			t.Fatalf("Create() error = %v", err)
		}
	}

	got, err := r.sessions.ByRefreshTokenHash(ctx, current.RefreshTokenHash)
	if err != nil || got.ID != current.ID || got.Family != family || !bytes.Equal(got.RefreshTokenHash, current.RefreshTokenHash) ||
		!got.SignedInAt.Equal(identityNow) || !got.RevokedAt.IsZero() || !got.ReplacedAt.IsZero() {
		t.Errorf("ByRefreshTokenHash() = %+v, %v, want the live session", got, err)
	}
	if role, err := r.sessions.LiveStaffRole(ctx, staff.ID, family, identityNow); err != nil || role != domain.RoleAgent {
		t.Errorf("LiveStaffRole() = %q, %v, want agent", role, err)
	}

	later := identityNow.Add(time.Minute)
	if err := r.sessions.Replace(ctx, current.ID, later); err != nil {
		t.Fatalf("Replace() error = %v", err)
	}
	if err := r.sessions.Replace(ctx, current.ID, later.Add(time.Minute)); err != nil {
		t.Fatalf("Replace(again) error = %v", err)
	}
	if got, _ := r.sessions.ByRefreshTokenHash(ctx, current.RefreshTokenHash); !got.RevokedAt.Equal(later) || !got.ReplacedAt.Equal(later) {
		t.Errorf("revoked at %v and replaced at %v, want the first replacement %v for both", got.RevokedAt, got.ReplacedAt, later)
	}
	if _, err := r.sessions.LiveStaffRole(ctx, staff.ID, family, later); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("LiveStaffRole(revoked family) error = %v, want ErrNotFound", err)
	}
	if _, err := r.sessions.LiveStaffRole(ctx, staff.ID, other, later); err != nil {
		t.Errorf("LiveStaffRole(other sign-in) error = %v, want it unaffected", err)
	}
	if _, err := r.sessions.LiveStaffRole(ctx, staff.ID, other, identityNow.Add(time.Hour)); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("LiveStaffRole(expired) error = %v, want ErrNotFound", err)
	}

	if err := r.sessions.RevokeAllForStaff(ctx, staff.ID, later); err != nil {
		t.Fatalf("RevokeAllForStaff() error = %v", err)
	}
	if got, _ := r.sessions.ByRefreshTokenHash(ctx, elsewhere.RefreshTokenHash); !got.RevokedAt.Equal(later) || !got.ReplacedAt.IsZero() {
		t.Errorf("revoked at %v and replaced at %v, want revoked but not replaced", got.RevokedAt, got.ReplacedAt)
	}
	if _, err := r.sessions.LiveStaffRole(ctx, staff.ID, other, later); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("LiveStaffRole(after RevokeAllForStaff) error = %v, want ErrNotFound", err)
	}
	if _, err := r.sessions.ByRefreshTokenHash(ctx, make([]byte, 32)); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("ByRefreshTokenHash(unknown) error = %v, want ErrNotFound", err)
	}
}

// The database refuses a session that began after it was created, and a
// replaced session that is not revoked (docs/database.md).
func TestSessionsTableRefusesInvalidRows(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))
	future := newSession(staff.ID, domain.SessionFamilyID(uuid.NewString()), "future")
	future.SignedInAt = identityNow.Add(time.Minute)
	if err := r.sessions.Create(ctx, future); err == nil {
		t.Error("Create(signed in after it was created) succeeded, want a refusal")
	}
	session := newSession(staff.ID, domain.SessionFamilyID(uuid.NewString()), "session")
	if err := r.sessions.Create(ctx, session); err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	if _, err := r.pool.Exec(ctx, "UPDATE sessions SET replaced_at = $1", identityNow); err == nil {
		t.Error("replacing a session without revoking it succeeded, want a refusal")
	}
}

func TestLiveStaffRoleNeedsAnActiveAccount(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAdmin))
	family := domain.SessionFamilyID(uuid.NewString())
	if err := r.sessions.Create(ctx, newSession(staff.ID, family, "token")); err != nil {
		t.Fatalf("Create() error = %v", err)
	}

	staff.Active = false
	if err := r.staff.Update(ctx, staff); err != nil {
		t.Fatalf("Update() error = %v", err)
	}
	if _, err := r.sessions.LiveStaffRole(ctx, staff.ID, family, identityNow); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("LiveStaffRole(inactive) error = %v, want ErrNotFound", err)
	}
	if err := r.sessions.RevokeFamily(ctx, family, identityNow); err != nil {
		t.Errorf("RevokeFamily() error = %v", err)
	}
	if err := r.sessions.RevokeFamily(ctx, "not a uuid", identityNow); err != nil {
		t.Errorf("RevokeFamily(not a UUID) error = %v, want nil", err)
	}
}

func TestDeleteExpiredForStaffKeepsLiveSessions(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))
	old := newSession(staff.ID, domain.SessionFamilyID(uuid.NewString()), "old")
	live := newSession(staff.ID, domain.SessionFamilyID(uuid.NewString()), "live")
	live.ExpiresAt = identityNow.Add(48 * time.Hour)
	for _, s := range []domain.Session{old, live} {
		if err := r.sessions.Create(ctx, s); err != nil {
			t.Fatalf("Create() error = %v", err)
		}
	}

	if err := r.sessions.DeleteExpiredForStaff(ctx, staff.ID, identityNow.Add(2*time.Hour)); err != nil {
		t.Fatalf("DeleteExpiredForStaff() error = %v", err)
	}
	var count int
	if err := r.pool.QueryRow(ctx, "SELECT count(*) FROM sessions").Scan(&count); err != nil || count != 1 {
		t.Errorf("sessions left = %d, %v, want 1", count, err)
	}
	if _, err := r.sessions.ByRefreshTokenHash(ctx, live.RefreshTokenHash); err != nil {
		t.Errorf("the live session is gone: %v", err)
	}
}

// Tidying expired sessions never waits for a transaction that holds one,
// such as a refresh of that token: it leaves the row for the next time.
func TestDeleteExpiredForStaffSkipsLockedSessions(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))
	held := newSession(staff.ID, domain.SessionFamilyID(uuid.NewString()), "held")
	free := newSession(staff.ID, domain.SessionFamilyID(uuid.NewString()), "free")
	for _, s := range []domain.Session{held, free} {
		if err := r.sessions.Create(ctx, s); err != nil {
			t.Fatalf("Create() error = %v", err)
		}
	}

	locked, release := make(chan struct{}), make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- r.unit.WithinTx(ctx, func(ctx context.Context) error {
			if _, err := r.sessions.ByRefreshTokenHash(ctx, held.RefreshTokenHash); err != nil {
				return err
			}
			close(locked)
			<-release
			return nil
		})
	}()
	<-locked
	tidyCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	err := r.sessions.DeleteExpiredForStaff(tidyCtx, staff.ID, identityNow.Add(2*time.Hour))
	cancel()
	close(release)
	if err != nil {
		t.Fatalf("DeleteExpiredForStaff() while a session is held error = %v, want no wait", err)
	}
	if err := <-done; err != nil {
		t.Fatalf("the holding transaction failed: %v", err)
	}
	if _, err := r.sessions.ByRefreshTokenHash(ctx, held.RefreshTokenHash); err != nil {
		t.Errorf("the held session was deleted: %v", err)
	}
	if _, err := r.sessions.ByRefreshTokenHash(ctx, free.RefreshTokenHash); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("ByRefreshTokenHash(free expired session) error = %v, want ErrNotFound", err)
	}
}

// A sign-in has one live refresh token at a time; its replaced tokens stay.
func TestSessionsKeepOneLiveTokenPerSignIn(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))
	family := domain.SessionFamilyID(uuid.NewString())
	first := newSession(staff.ID, family, "first")
	if err := r.sessions.Create(ctx, first); err != nil {
		t.Fatalf("Create() error = %v", err)
	}

	if err := r.sessions.Create(ctx, newSession(staff.ID, family, "second live")); err == nil {
		t.Error("Create(second live session of a sign-in) succeeded, want a refusal")
	}
	if err := r.sessions.Replace(ctx, first.ID, identityNow); err != nil {
		t.Fatalf("Replace() error = %v", err)
	}
	if err := r.sessions.Create(ctx, newSession(staff.ID, family, "replacement")); err != nil {
		t.Errorf("Create(replacement of a revoked session) error = %v", err)
	}
}

// ByIDForUpdate makes changes to one account wait for each other, but not
// the sessions opened for it, whose key share lock it leaves free.
func TestByIDForUpdateLocksTheAccount(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))

	locked, release := make(chan struct{}), make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- r.unit.WithinTx(ctx, func(ctx context.Context) error {
			if _, err := r.staff.ByIDForUpdate(ctx, staff.ID); err != nil {
				return err
			}
			close(locked)
			<-release
			return nil
		})
	}()
	<-locked

	sessionCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	err := r.sessions.Create(sessionCtx, newSession(staff.ID, domain.SessionFamilyID(uuid.NewString()), "token"))
	cancel()
	if err != nil {
		t.Errorf("Create(session) while the account is locked error = %v, want no wait", err)
	}
	second := make(chan error, 1)
	go func() {
		second <- r.unit.WithinTx(ctx, func(ctx context.Context) error {
			_, err := r.staff.ByIDForUpdate(ctx, staff.ID)
			return err
		})
	}()
	select {
	case err := <-second:
		t.Fatalf("a second ByIDForUpdate (%v) did not wait for the first transaction", err)
	case <-time.After(300 * time.Millisecond):
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("first transaction error = %v", err)
	}
	if err := <-second; err != nil {
		t.Errorf("second ByIDForUpdate error = %v", err)
	}
	if _, err := r.staff.ByIDForUpdate(ctx, "not a uuid"); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("ByIDForUpdate(not a UUID) error = %v, want ErrNotFound", err)
	}
}

// DeleteUnusedByPurpose removes the unused links of one purpose, whoever
// they are for, and keeps the others.
func TestDeleteUnusedByPurpose(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	ana := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAdmin))
	bob := r.mustCreateStaff(t, newStaff("bob@example.com", domain.RoleAdmin))
	newLink := func(staff domain.StaffID, purpose domain.TokenPurpose, token string) []byte {
		hash := sha256.Sum256([]byte(token))
		err := r.links.Create(ctx, domain.OneTimeToken{
			ID: domain.OneTimeTokenID(uuid.Must(uuid.NewV7()).String()), Purpose: purpose, TokenHash: hash[:],
			StaffID: staff, ExpiresAt: identityNow.Add(time.Hour), CreatedAt: identityNow,
		})
		if err != nil {
			t.Fatalf("Create(link) error = %v", err)
		}
		return hash[:]
	}
	anaSetup := newLink(ana.ID, domain.PurposeSetup, "ana setup")
	bobSetup := newLink(bob.ID, domain.PurposeSetup, "bob setup")
	invitation := newLink(bob.ID, domain.PurposeInvitation, "bob invitation")
	usedSetup := newLink(ana.ID, domain.PurposeSetup, "used setup")
	used, _ := r.links.ByHash(ctx, usedSetup)
	if err := r.links.MarkUsed(ctx, used.ID, identityNow); err != nil {
		t.Fatalf("MarkUsed() error = %v", err)
	}

	if err := r.links.DeleteUnusedByPurpose(ctx, domain.PurposeSetup); err != nil {
		t.Fatalf("DeleteUnusedByPurpose() error = %v", err)
	}
	for name, hash := range map[string][]byte{"ana's setup": anaSetup, "bob's setup": bobSetup} {
		if _, err := r.links.ByHash(ctx, hash); !errors.Is(err, domain.ErrNotFound) {
			t.Errorf("ByHash(%s) error = %v, want ErrNotFound", name, err)
		}
	}
	for name, hash := range map[string][]byte{"invitation": invitation, "used setup": usedSetup} {
		if _, err := r.links.ByHash(ctx, hash); err != nil {
			t.Errorf("ByHash(%s) error = %v, want it kept", name, err)
		}
	}
}

func TestOneTimeTokenRepositoryStoresLinks(t *testing.T) {
	r := newIdentityRepos(t)
	ctx := context.Background()
	staff := r.mustCreateStaff(t, newStaff("ana@example.com", domain.RoleAgent))
	hash := sha256.Sum256([]byte("link"))
	link := domain.OneTimeToken{
		ID: domain.OneTimeTokenID(uuid.Must(uuid.NewV7()).String()), Purpose: domain.PurposeInvitation,
		TokenHash: hash[:], StaffID: staff.ID, ExpiresAt: identityNow.Add(time.Hour), CreatedAt: identityNow,
	}
	if err := r.links.Create(ctx, link); err != nil {
		t.Fatalf("Create() error = %v", err)
	}

	got, err := r.links.ByHash(ctx, hash[:])
	if err != nil || got.ID != link.ID || got.Purpose != link.Purpose || got.StaffID != staff.ID || !got.UsedAt.IsZero() {
		t.Errorf("ByHash() = %+v, %v, want the link", got, err)
	}
	if err := r.links.MarkUsed(ctx, link.ID, identityNow); err != nil {
		t.Fatalf("MarkUsed() error = %v", err)
	}
	if got, _ := r.links.ByHash(ctx, hash[:]); !got.UsedAt.Equal(identityNow) {
		t.Errorf("used at %v, want %v", got.UsedAt, identityNow)
	}

	// DeleteUnusedForStaff keeps the used link and removes the others.
	unusedHash := sha256.Sum256([]byte("unused"))
	unused := link
	unused.ID, unused.TokenHash, unused.UsedAt = domain.OneTimeTokenID(uuid.Must(uuid.NewV7()).String()), unusedHash[:], time.Time{}
	if err := r.links.Create(ctx, unused); err != nil {
		t.Fatalf("Create(unused) error = %v", err)
	}
	if err := r.links.DeleteUnusedForStaff(ctx, staff.ID); err != nil {
		t.Fatalf("DeleteUnusedForStaff() error = %v", err)
	}
	if _, err := r.links.ByHash(ctx, unusedHash[:]); !errors.Is(err, domain.ErrNotFound) {
		t.Errorf("ByHash(unused) error = %v, want ErrNotFound", err)
	}
	if _, err := r.links.ByHash(ctx, hash[:]); err != nil {
		t.Errorf("ByHash(used) error = %v, want the used link kept", err)
	}
}
