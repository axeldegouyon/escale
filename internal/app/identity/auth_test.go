package identity

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

func TestLogInGivesTokensForTheRightPassword(t *testing.T) {
	f := newFixture(t)
	id := f.addStaff(t, "ana@example.com", domain.RoleAdmin)

	tokens, err := f.auth.LogIn(context.Background(), "  Ana@Example.com", password)
	if err != nil {
		t.Fatalf("LogIn() error = %v", err)
	}
	now := f.clock.Now()
	if tokens.AccessExpiresAt != now.Add(AccessTokenTTL) || tokens.RefreshExpiresAt != now.Add(RefreshTokenTTL) {
		t.Errorf("expiries = %v and %v, want %v and %v", tokens.AccessExpiresAt, tokens.RefreshExpiresAt, now.Add(AccessTokenTTL), now.Add(RefreshTokenTTL))
	}
	if !isSecretShaped(tokens.RefreshToken) {
		t.Errorf("refresh token %q is not 32 random bytes in base64url", tokens.RefreshToken)
	}
	for _, session := range f.store.sessions {
		if strings.Contains(string(session.RefreshTokenHash), tokens.RefreshToken) {
			t.Error("the refresh token is stored as is")
		}
	}
	principal, err := f.auth.Authenticate(context.Background(), tokens.AccessToken)
	if err != nil || principal.StaffID != id || principal.Role != domain.RoleAdmin {
		t.Errorf("Authenticate() = %+v, %v, want admin %s", principal, err, id)
	}
	if staff := f.store.staff[id]; !staff.LastLoginAt.Equal(now) {
		t.Errorf("last login = %v, want %v", staff.LastLoginAt, now)
	}
}

// The answer never tells whether the email has an account.
func TestLogInRefusesWrongCredentialsAlike(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	pending, _ := newID()
	f.store.staff[domain.StaffID(pending)] = domain.StaffUser{ID: domain.StaffID(pending), Email: "pending@example.com", Role: domain.RoleAgent, Active: true}
	inactive := f.addStaff(t, "gone@example.com", domain.RoleAgent)
	gone := f.store.staff[inactive]
	gone.Active = false
	f.store.staff[inactive] = gone

	for _, email := range []string{"ana@example.com", "nobody@example.com", "pending@example.com", "gone@example.com", "not an email"} {
		pw := password
		if email == "ana@example.com" {
			pw = "wrong password!"
		}
		_, err := f.auth.LogIn(context.Background(), email, pw)
		if !errors.Is(err, domain.ErrUnauthenticated) || err.Error() != errBadCredentials.Error() {
			t.Errorf("LogIn(%s) error = %v, want errBadCredentials", email, err)
		}
	}
	// Each refusal without a password to check still did the work of one.
	if f.hasher.dummyCalls != 4 {
		t.Errorf("dummy checks = %d, want 4", f.hasher.dummyCalls)
	}
}

// US-08: given 5 failed logins, when a sixth is tried, the account waits.
func TestLogInWaitsAfterFiveFailures(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	ctx := context.Background()

	for i := range domain.LoginFailuresBeforeWait {
		if _, err := f.auth.LogIn(ctx, "ana@example.com", "wrong password!"); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Fatalf("failure %d: error = %v, want ErrUnauthenticated", i+1, err)
		}
	}

	_, err := f.auth.LogIn(ctx, "ana@example.com", password)
	var retry *domain.RetryAfterError
	if !errors.As(err, &retry) || retry.Wait != domain.FirstLoginWait {
		t.Fatalf("sixth attempt error = %v, want a wait of %v even with the right password", err, domain.FirstLoginWait)
	}

	f.clock.Advance(domain.FirstLoginWait)
	if _, err := f.auth.LogIn(ctx, "ana@example.com", "wrong password!"); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Fatalf("attempt after the wait: error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.auth.LogIn(ctx, "ana@example.com", password); !errors.As(err, &retry) || retry.Wait != 2*domain.FirstLoginWait {
		t.Fatalf("attempt after a new failure: error = %v, want a wait of %v", err, 2*domain.FirstLoginWait)
	}

	f.clock.Advance(2 * domain.FirstLoginWait)
	if _, err := f.auth.LogIn(ctx, "ana@example.com", password); err != nil {
		t.Fatalf("right password after the wait: error = %v", err)
	}
	// A success starts the count over.
	if _, err := f.auth.LogIn(ctx, "ana@example.com", "wrong password!"); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Fatalf("failure after a success: error = %v, want ErrUnauthenticated, without a wait", err)
	}
	if !strings.Contains(f.logs.String(), "staff account waits after failed sign-ins") || strings.Contains(f.logs.String(), "ana@") {
		t.Errorf("logs = %s, want the wait logged without the email", f.logs)
	}
}

// Attempts that keep colliding with other attempts are asked to wait, not
// let through uncounted.
func TestLogInAsksToWaitUnderContention(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	f.store.countConflicts = countAttemptTries

	_, err := f.auth.LogIn(context.Background(), "ana@example.com", password)
	var retry *domain.RetryAfterError
	if !errors.As(err, &retry) || retry.Wait != contentionWait {
		t.Errorf("LogIn() error = %v, want a wait of %v", err, contentionWait)
	}

	f.store.countConflicts = countAttemptTries - 1
	if _, err := f.auth.LogIn(context.Background(), "ana@example.com", password); err != nil {
		t.Errorf("LogIn() after fewer conflicts = %v, want success", err)
	}
}

func TestRefreshReplacesTheTokens(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	first, principal := f.signIn(t, "ana@example.com")

	f.clock.Advance(time.Hour)
	second, err := f.auth.Refresh(context.Background(), first.RefreshToken)
	if err != nil {
		t.Fatalf("Refresh() error = %v", err)
	}
	if second.RefreshToken == first.RefreshToken || second.AccessToken == first.AccessToken {
		t.Error("Refresh() returned the same tokens")
	}
	again, err := f.auth.Authenticate(context.Background(), second.AccessToken)
	if err != nil || again.Family != principal.Family {
		t.Errorf("Authenticate(refreshed) = %+v, %v, want the same sign-in %s", again, err, principal.Family)
	}
}

// A sign-in kept alive by refreshes leaves no expired session behind, even
// though it never signs in again.
func TestRefreshDeletesExpiredSessions(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	tokens, _ := f.signIn(t, "ana@example.com")

	for range 10 {
		f.clock.Advance(24 * time.Hour)
		var err error
		if tokens, err = f.auth.Refresh(context.Background(), tokens.RefreshToken); err != nil {
			t.Fatalf("Refresh() error = %v", err)
		}
	}
	for _, session := range f.store.sessions {
		if session.ExpiresAt.Before(f.clock.Now()) {
			t.Errorf("session %s expired at %v and is still stored", session.ID, session.ExpiresAt)
		}
	}
}

// A sign-in kept alive by weekly refreshes still ends SignInLifetime after
// it began, so a stolen refresh token kept in use stops working by then.
func TestRefreshNeverExtendsASignInPastItsLifetime(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	tokens, _ := f.signIn(t, "ana@example.com")
	end := f.clock.Now().Add(SignInLifetime)

	for range 4 {
		f.clock.Advance(6 * 24 * time.Hour)
		var err error
		if tokens, err = f.auth.Refresh(ctx, tokens.RefreshToken); err != nil {
			t.Fatalf("Refresh() on day %v error = %v", f.clock.Now().Sub(end.Add(-SignInLifetime)), err)
		}
		if tokens.RefreshExpiresAt.After(end) {
			t.Errorf("refresh token expires at %v, after the end of the sign-in %v", tokens.RefreshExpiresAt, end)
		}
	}
	if !tokens.RefreshExpiresAt.Equal(end) {
		t.Errorf("refresh token of day 24 expires at %v, want the end of the sign-in %v", tokens.RefreshExpiresAt, end)
	}

	// Ten minutes before the end, the new tokens last ten minutes.
	f.clock.Advance(end.Add(-10 * time.Minute).Sub(f.clock.Now()))
	tokens, err := f.auth.Refresh(ctx, tokens.RefreshToken)
	if err != nil {
		t.Fatalf("Refresh() before the end error = %v", err)
	}
	if !tokens.RefreshExpiresAt.Equal(end) || !tokens.AccessExpiresAt.Equal(end) {
		t.Errorf("expiries = %v and %v, want both at the end of the sign-in %v", tokens.AccessExpiresAt, tokens.RefreshExpiresAt, end)
	}

	f.clock.Advance(10 * time.Minute)
	if _, err := f.auth.Refresh(ctx, tokens.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Refresh() at the end of the sign-in error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.auth.Authenticate(ctx, tokens.AccessToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate() at the end of the sign-in error = %v, want ErrUnauthenticated", err)
	}
}

// A refresh token revoked by a sign-out or a password change, presented by
// a client that kept it, is refused without raising the theft alarm, and
// leaves the member's other sign-ins alone.
func TestRefreshWithARevokedTokenRaisesNoAlarm(t *testing.T) {
	revocations := map[string]func(t *testing.T, f *fixture, tokens Tokens, principal domain.StaffPrincipal) Tokens{
		"sign-out": func(t *testing.T, f *fixture, tokens Tokens, _ domain.StaffPrincipal) Tokens {
			if err := f.auth.LogOut(context.Background(), tokens.RefreshToken); err != nil {
				t.Fatalf("LogOut() error = %v", err)
			}
			other, _ := f.signIn(t, "ana@example.com")
			return other
		},
		"password change": func(t *testing.T, f *fixture, _ Tokens, principal domain.StaffPrincipal) Tokens {
			other, err := f.auth.ChangePassword(context.Background(), principal, password, "a brand new password")
			if err != nil {
				t.Fatalf("ChangePassword() error = %v", err)
			}
			return other
		},
	}
	for name, revoke := range revocations {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			f.addStaff(t, "ana@example.com", domain.RoleAgent)
			stale, principal := f.signIn(t, "ana@example.com")
			current := revoke(t, f, stale, principal)

			if _, err := f.auth.Refresh(context.Background(), stale.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
				t.Errorf("Refresh(revoked token) error = %v, want ErrUnauthenticated", err)
			}
			if strings.Contains(f.logs.String(), "replaced refresh token") {
				t.Errorf("a revoked token raised the theft alarm:\n%s", f.logs.String())
			}
			if _, err := f.auth.Authenticate(context.Background(), current.AccessToken); err != nil {
				t.Errorf("Authenticate(current sign-in) error = %v, want it unaffected", err)
			}
		})
	}
}

// A replaced refresh token used again reveals a stolen copy: the whole
// sign-in is revoked.
func TestRefreshWithAReplacedTokenRevokesTheSignIn(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	first, _ := f.signIn(t, "ana@example.com")
	second, err := f.auth.Refresh(context.Background(), first.RefreshToken)
	if err != nil {
		t.Fatalf("Refresh() error = %v", err)
	}

	if _, err := f.auth.Refresh(context.Background(), first.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Fatalf("Refresh(replaced) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.auth.Refresh(context.Background(), second.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Refresh(latest, after a reuse) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.auth.Authenticate(context.Background(), second.AccessToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate(after a reuse) error = %v, want ErrUnauthenticated", err)
	}
	if !strings.Contains(f.logs.String(), "a replaced refresh token was used again") {
		t.Errorf("logs = %s, want the reuse logged", f.logs)
	}
}

func TestRefreshRefusesBadTokens(t *testing.T) {
	f := newFixture(t)
	id := f.addStaff(t, "ana@example.com", domain.RoleAgent)
	tokens, _ := f.signIn(t, "ana@example.com")
	unknown, _ := newSecret()

	for name, token := range map[string]string{"empty": "", "malformed": "abc", "unknown": unknown} {
		if _, err := f.auth.Refresh(context.Background(), token); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("Refresh(%s) error = %v, want ErrUnauthenticated", name, err)
		}
	}

	f.clock.Advance(RefreshTokenTTL)
	if _, err := f.auth.Refresh(context.Background(), tokens.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Refresh(expired) error = %v, want ErrUnauthenticated", err)
	}

	f.clock.Advance(-time.Hour)
	staff := f.store.staff[id]
	staff.Active = false
	f.store.staff[id] = staff
	if _, err := f.auth.Refresh(context.Background(), tokens.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Refresh(deactivated account) error = %v, want ErrUnauthenticated", err)
	}
}

func TestLogOutEndsTheSignIn(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	tokens, _ := f.signIn(t, "ana@example.com")
	other, _ := f.signIn(t, "ana@example.com")

	if err := f.auth.LogOut(context.Background(), tokens.RefreshToken); err != nil {
		t.Fatalf("LogOut() error = %v", err)
	}
	if _, err := f.auth.Authenticate(context.Background(), tokens.AccessToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate(after sign-out) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.auth.Refresh(context.Background(), tokens.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Refresh(after sign-out) error = %v, want ErrUnauthenticated", err)
	}
	if _, err := f.auth.Authenticate(context.Background(), other.AccessToken); err != nil {
		t.Errorf("Authenticate(other sign-in) error = %v, want it unaffected", err)
	}
	for _, token := range []string{"", tokens.RefreshToken} {
		if err := f.auth.LogOut(context.Background(), token); err != nil {
			t.Errorf("LogOut(again) error = %v, want nil", err)
		}
	}
}

// A role change applies at the next request, not when the token expires.
func TestAuthenticateReadsTheCurrentRole(t *testing.T) {
	f := newFixture(t)
	id := f.addStaff(t, "ana@example.com", domain.RoleAdmin)
	tokens, _ := f.signIn(t, "ana@example.com")

	staff := f.store.staff[id]
	staff.Role = domain.RoleAgent
	f.store.staff[id] = staff

	principal, err := f.auth.Authenticate(context.Background(), tokens.AccessToken)
	if err != nil || principal.Role != domain.RoleAgent {
		t.Errorf("Authenticate() = %+v, %v, want the agent role", principal, err)
	}
}

func TestAuthenticateRefusesBadTokens(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	tokens, _ := f.signIn(t, "ana@example.com")

	if _, err := f.auth.Authenticate(context.Background(), "garbage"); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate(garbage) error = %v, want ErrUnauthenticated", err)
	}
	f.clock.Advance(AccessTokenTTL)
	if _, err := f.auth.Authenticate(context.Background(), tokens.AccessToken); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Authenticate(expired) error = %v, want ErrUnauthenticated", err)
	}
}

// US-08: sessions are revoked on password change; the caller stays signed in.
func TestChangePasswordRevokesTheOtherSessions(t *testing.T) {
	f := newFixture(t)
	id := f.addStaff(t, "ana@example.com", domain.RoleAgent)
	here, principal := f.signIn(t, "ana@example.com")
	elsewhere, _ := f.signIn(t, "ana@example.com")
	ctx := context.Background()

	tokens, err := f.auth.ChangePassword(ctx, principal, password, "a brand new passphrase")
	if err != nil {
		t.Fatalf("ChangePassword() error = %v", err)
	}
	for name, old := range map[string]Tokens{"this device": here, "another device": elsewhere} {
		if _, err := f.auth.Authenticate(ctx, old.AccessToken); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("Authenticate(%s, old token) error = %v, want ErrUnauthenticated", name, err)
		}
		if _, err := f.auth.Refresh(ctx, old.RefreshToken); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("Refresh(%s, old token) error = %v, want ErrUnauthenticated", name, err)
		}
	}
	if _, err := f.auth.Authenticate(ctx, tokens.AccessToken); err != nil {
		t.Errorf("Authenticate(new token) error = %v", err)
	}
	if _, err := f.auth.LogIn(ctx, "ana@example.com", "a brand new passphrase"); err != nil {
		t.Errorf("LogIn(new password) error = %v", err)
	}
	if staff := f.store.staff[id]; !staff.PasswordChangedAt.Equal(f.clock.Now()) {
		t.Errorf("password changed at %v, want %v", staff.PasswordChangedAt, f.clock.Now())
	}
}

// setStaff changes the stored account id with change, as another request
// would.
func (f *fixture) setStaff(id domain.StaffID, change func(*domain.StaffUser)) {
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	staff := f.store.staff[id]
	change(&staff)
	f.store.staff[id] = staff
}

// A deactivation or a password change committed while a sign-in checks the
// password has revoked the member's sessions: the sign-in must not open a
// new one that escapes it.
func TestLogInRacingAChangeOpensNoSession(t *testing.T) {
	changes := map[string]func(*domain.StaffUser){
		"deactivation":    func(s *domain.StaffUser) { s.Active = false },
		"password change": func(s *domain.StaffUser) { s.PasswordHash = "hash:a password reset by link" },
	}
	for name, change := range changes {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			id := f.addStaff(t, "ana@example.com", domain.RoleAgent)
			f.hasher.duringVerify = func() { f.setStaff(id, change) }

			if _, err := f.auth.LogIn(context.Background(), "ana@example.com", password); !errors.Is(err, domain.ErrUnauthenticated) {
				t.Errorf("LogIn() error = %v, want ErrUnauthenticated", err)
			}
			if len(f.store.sessions) != 0 {
				t.Errorf("%d sessions opened, want none", len(f.store.sessions))
			}
		})
	}
}

// A password change racing another one, such as a reset by link, is refused
// rather than overwriting it.
func TestChangePasswordRacingAnotherChangeIsRefused(t *testing.T) {
	f := newFixture(t)
	id := f.addStaff(t, "ana@example.com", domain.RoleAgent)
	_, principal := f.signIn(t, "ana@example.com")
	f.hasher.duringVerify = func() {
		f.setStaff(id, func(s *domain.StaffUser) { s.PasswordHash = "hash:a password reset by link" })
	}

	_, err := f.auth.ChangePassword(context.Background(), principal, password, "a brand new password")
	var validation *domain.ValidationError
	if !errors.As(err, &validation) || validation.Fields[0].Field != "current_password" {
		t.Errorf("ChangePassword() error = %v, want a validation error on current_password", err)
	}
	if stored := f.store.staff[id].PasswordHash; stored != "hash:a password reset by link" {
		t.Errorf("password hash = %q, want the reset one kept", stored)
	}
}

func TestChangePasswordChecksBothPasswords(t *testing.T) {
	f := newFixture(t)
	f.addStaff(t, "ana@example.com", domain.RoleAgent)
	_, principal := f.signIn(t, "ana@example.com")
	ctx := context.Background()

	tests := []struct {
		name, current, next, field string
	}{
		{"wrong current password", "wrong password!", "a brand new passphrase", "current_password"},
		{"short new password", password, "short", "new_password"},
	}
	for _, tt := range tests {
		_, err := f.auth.ChangePassword(ctx, principal, tt.current, tt.next)
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || validation.Fields[0].Field != tt.field {
			t.Errorf("%s: error = %v, want a validation error on %s", tt.name, err, tt.field)
		}
	}
	if _, err := f.auth.LogIn(ctx, "ana@example.com", password); err != nil {
		t.Errorf("the password changed after refused changes: %v", err)
	}
}
