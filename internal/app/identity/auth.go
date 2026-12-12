package identity

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

// countAttemptTries bounds the tries to count a sign-in attempt while other
// attempts on the same account change its count at the same time.
const countAttemptTries = 3

// contentionWait is the wait asked of a sign-in that could not be counted
// because of other attempts on the same account at the same time.
const contentionWait = time.Second

// errBadCredentials is the error of a sign-in refused for its email or
// password. It never says which, so a client cannot learn which emails
// have an account.
var errBadCredentials = fmt.Errorf("wrong email or password: %w", domain.ErrUnauthenticated)

// errBadRefreshToken is the error of a refresh token that is unknown,
// replaced, revoked or expired.
var errBadRefreshToken = fmt.Errorf("the refresh token is not valid: %w", domain.ErrUnauthenticated)

// wrongCurrentPassword returns the error of a password change whose current
// password is wrong, or was changed by another request meanwhile.
func wrongCurrentPassword() error {
	return &domain.ValidationError{Fields: []domain.FieldError{{Field: "current_password", Reason: "is not the current password"}}}
}

// Tokens are the credentials a sign-in or a refresh gives a client.
type Tokens struct {
	// IssuedAt is when the tokens were made.
	IssuedAt time.Time
	// AccessToken goes with each request, as a bearer token, until AccessExpiresAt.
	AccessToken     string
	AccessExpiresAt time.Time
	// RefreshToken gets new tokens, once, until RefreshExpiresAt.
	RefreshToken     string
	RefreshExpiresAt time.Time
}

// AuthDependencies are the collaborators of an AuthService.
type AuthDependencies struct {
	Staff    domain.StaffRepository
	Sessions domain.SessionRepository
	Hasher   domain.PasswordHasher
	Tokens   domain.AccessTokens
	Unit     domain.UnitOfWork
	Clock    domain.Clock
	// Logger receives the security events, with IDs only.
	Logger *slog.Logger
}

// AuthService signs staff members in and out and checks their tokens.
type AuthService struct {
	deps AuthDependencies
}

// NewAuthService returns the service.
//
// deps are its collaborators, all required. It returns the service.
func NewAuthService(deps AuthDependencies) *AuthService {
	return &AuthService{deps: deps}
}

// LogIn signs a staff member in with their email and password. From the
// fifth failure in a row, the account waits before the next attempt (US-08).
//
// It returns new tokens; an error wrapping domain.ErrUnauthenticated when
// the email or the password is wrong, or the account cannot sign in; a
// *domain.RetryAfterError while the account waits; an error wrapping
// domain.ErrUnavailable when the server is too busy to check a password;
// or the error of the storage.
func (s *AuthService) LogIn(ctx context.Context, email, password string) (Tokens, error) {
	staff, err := s.signInAccount(ctx, email)
	if errors.Is(err, domain.ErrNotFound) {
		// The same work as a real check, so the answer time does not tell
		// whether the account exists.
		if _, err := s.deps.Hasher.Verify(ctx, "", password); err != nil {
			return Tokens{}, err
		}
		return Tokens{}, errBadCredentials
	}
	if err != nil {
		return Tokens{}, err
	}
	if err := s.checkPassword(ctx, &staff, password); err != nil {
		return Tokens{}, err
	}

	var tokens Tokens
	err = s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.lockCheckedAccount(ctx, staff); err != nil {
			return err
		}
		now := s.deps.Clock.Now()
		if err := s.deps.Staff.RecordLogin(ctx, staff.ID, now); err != nil {
			return err
		}
		// Each sign-in tidies the member's expired sessions, which keeps
		// the table small without a job.
		if err := s.deps.Sessions.DeleteExpiredForStaff(ctx, staff.ID, now); err != nil {
			return err
		}
		family, err := newID()
		if err != nil {
			return err
		}
		tokens, err = s.openSession(ctx, staff.ID, domain.SessionFamilyID(family), now, now)
		return err
	})
	if err != nil {
		return Tokens{}, fmt.Errorf("sign staff %s in: %w", staff.ID, err)
	}
	return tokens, nil
}

// signInAccount returns the account that may sign in with email.
//
// It returns an error wrapping domain.ErrNotFound when the email is not a
// valid address, has no account, or its account cannot sign in, or the
// error of the storage.
func (s *AuthService) signInAccount(ctx context.Context, email string) (domain.StaffUser, error) {
	normalized, err := domain.NormalizeEmail(email)
	if err != nil {
		return domain.StaffUser{}, fmt.Errorf("sign-in email: %w", domain.ErrNotFound)
	}
	staff, err := s.deps.Staff.ByEmail(ctx, normalized)
	if err != nil {
		return domain.StaffUser{}, err
	}
	if !staff.CanSignIn() {
		return domain.StaffUser{}, fmt.Errorf("staff %s cannot sign in: %w", staff.ID, domain.ErrNotFound)
	}
	return staff, nil
}

// checkPassword counts a sign-in attempt on staff, then checks password.
// The attempt is counted before the check, so attempts sent together cannot
// all slip in before the wait starts; a success clears the count.
//
// staff is the account, refreshed when other attempts changed it. It
// returns nil when the password matches; errBadCredentials when it does
// not; a *domain.RetryAfterError while the account waits; or the error of
// the hasher or the storage.
func (s *AuthService) checkPassword(ctx context.Context, staff *domain.StaffUser, password string) error {
	if err := s.countAttempt(ctx, staff); err != nil {
		return err
	}
	ok, err := s.deps.Hasher.Verify(ctx, staff.PasswordHash, password)
	if err != nil {
		return fmt.Errorf("check the password of staff %s: %w", staff.ID, err)
	}
	if !ok {
		if staff.FailedLogins+1 >= domain.LoginFailuresBeforeWait {
			s.deps.Logger.InfoContext(ctx, "staff account waits after failed sign-ins",
				"staff_id", staff.ID, "failed_logins", staff.FailedLogins+1)
		}
		return errBadCredentials
	}
	return nil
}

// lockCheckedAccount locks, in the caller's transaction, the account whose
// password was just checked, and makes sure it is unchanged: still able to
// sign in, with the same password. A deactivation, a password change or a
// reset committed during the check has already revoked the member's
// sessions, so the session opened next would escape it.
//
// ctx carries the caller's transaction. checked is the account as it was
// when its password was checked. It returns errBadCredentials when the
// account changed in between, or the error of the storage.
func (s *AuthService) lockCheckedAccount(ctx context.Context, checked domain.StaffUser) error {
	current, err := s.deps.Staff.ByIDForUpdate(ctx, checked.ID)
	if errors.Is(err, domain.ErrNotFound) {
		return errBadCredentials
	}
	if err != nil {
		return err
	}
	if !current.CanSignIn() || current.PasswordHash != checked.PasswordHash {
		return errBadCredentials
	}
	return nil
}

// countAttempt counts one more attempt that may fail on staff, unless the
// account waits.
//
// staff is the account, read again when another attempt changed it in
// between. It returns a *domain.RetryAfterError while the account waits, or
// when other attempts kept changing it; or the error of the storage.
func (s *AuthService) countAttempt(ctx context.Context, staff *domain.StaffUser) error {
	for range countAttemptTries {
		now := s.deps.Clock.Now()
		if wait := staff.LoginWait(now); wait > 0 {
			return &domain.RetryAfterError{Wait: wait}
		}
		failures, lockedUntil := domain.NextLoginAttempt(staff.FailedLogins, now)
		counted, err := s.deps.Staff.CountLoginAttempt(ctx, staff.ID, staff.FailedLogins, failures, lockedUntil, now)
		if err != nil {
			return err
		}
		if counted {
			return nil
		}
		if *staff, err = s.deps.Staff.ByID(ctx, staff.ID); err != nil {
			return err
		}
	}
	return &domain.RetryAfterError{Wait: contentionWait}
}

// Refresh exchanges a refresh token for new tokens of the same sign-in. The
// token works once: it is revoked and replaced. Presenting a replaced token
// again means two parties hold it, one of them a thief, so the whole sign-in
// is revoked and both must sign in again. The new tokens never outlive
// SignInLifetime from the sign-in.
//
// It returns the new tokens, an error wrapping domain.ErrUnauthenticated
// when the token is unknown, replaced, revoked or expired, when the sign-in
// reached its lifetime, or when the account cannot sign in any more, or the
// error of the storage.
func (s *AuthService) Refresh(ctx context.Context, refreshToken string) (Tokens, error) {
	if !isSecretShaped(refreshToken) {
		return Tokens{}, errBadRefreshToken
	}
	var tokens Tokens
	var reused domain.Session
	err := s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		session, err := s.deps.Sessions.ByRefreshTokenHash(ctx, hashSecret(refreshToken))
		if errors.Is(err, domain.ErrNotFound) {
			return errBadRefreshToken
		}
		if err != nil {
			return err
		}
		now := s.deps.Clock.Now()
		if !session.RevokedAt.IsZero() {
			if session.ReplacedAt.IsZero() {
				// Revoked by a sign-out, a password change or a
				// deactivation, which revoked the whole sign-in already:
				// a client kept a stale token, no thief is revealed.
				return errBadRefreshToken
			}
			// Committed, unlike the errors: the revocation must hold.
			reused = session
			return s.deps.Sessions.RevokeFamily(ctx, session.Family, now)
		}
		if !session.ExpiresAt.After(now) {
			return errBadRefreshToken
		}
		if _, err := s.deps.Sessions.LiveStaffRole(ctx, session.StaffID, session.Family, now); errors.Is(err, domain.ErrNotFound) {
			return errBadRefreshToken
		} else if err != nil {
			return err
		}
		// A sign-in kept alive by refreshes may never sign in again, so
		// refreshes tidy the expired sessions too.
		if err := s.deps.Sessions.DeleteExpiredForStaff(ctx, session.StaffID, now); err != nil {
			return err
		}
		if err := s.deps.Sessions.Replace(ctx, session.ID, now); err != nil {
			return err
		}
		tokens, err = s.openSession(ctx, session.StaffID, session.Family, session.SignedInAt, now)
		return err
	})
	if err != nil {
		return Tokens{}, fmt.Errorf("refresh: %w", err)
	}
	if reused.ID != "" {
		s.deps.Logger.WarnContext(ctx, "a replaced refresh token was used again: the sign-in is revoked",
			"staff_id", reused.StaffID, "session_family", reused.Family)
		return Tokens{}, errBadRefreshToken
	}
	return tokens, nil
}

// LogOut revokes the sign-in a refresh token belongs to, with every token it
// gave. An unknown token is ignored, so signing out twice is harmless.
//
// It returns the error of the storage.
func (s *AuthService) LogOut(ctx context.Context, refreshToken string) error {
	if !isSecretShaped(refreshToken) {
		return nil
	}
	err := s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		session, err := s.deps.Sessions.ByRefreshTokenHash(ctx, hashSecret(refreshToken))
		if errors.Is(err, domain.ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		return s.deps.Sessions.RevokeFamily(ctx, session.Family, s.deps.Clock.Now())
	})
	if err != nil {
		return fmt.Errorf("sign out: %w", err)
	}
	return nil
}

// Authenticate finds the staff member an access token acts for. Besides
// the token's signature and expiry, it checks at every request that the
// account is active and the sign-in is not revoked, and it reads the
// current role: a deactivation, a sign-out, a password change or a role
// change applies at once, not when the token expires.
//
// It returns the principal, an error wrapping domain.ErrUnauthenticated
// when the token or its sign-in is not valid, or the error of the storage.
func (s *AuthService) Authenticate(ctx context.Context, accessToken string) (domain.StaffPrincipal, error) {
	now := s.deps.Clock.Now()
	claims, err := s.deps.Tokens.Verify(accessToken, domain.AudienceStaff, now)
	if err != nil {
		return domain.StaffPrincipal{}, err
	}
	staffID := domain.StaffID(claims.Subject)
	role, err := s.deps.Sessions.LiveStaffRole(ctx, staffID, claims.Family, now)
	if errors.Is(err, domain.ErrNotFound) {
		return domain.StaffPrincipal{}, fmt.Errorf("staff %s: the sign-in ended: %w", staffID, domain.ErrUnauthenticated)
	}
	if err != nil {
		return domain.StaffPrincipal{}, fmt.Errorf("authenticate staff %s: %w", staffID, err)
	}
	return domain.StaffPrincipal{StaffID: staffID, Role: role, Family: claims.Family}, nil
}

// ChangePassword replaces the password of the signed-in staff member. Every
// sign-in of the member is revoked (US-08), and the caller gets new tokens
// so they stay signed in on this device only. Wrong current passwords count
// as failed sign-ins.
//
// principal is the signed-in member. It returns the new tokens; a
// *domain.ValidationError when the new password breaks the rules or the
// current one is wrong; a *domain.RetryAfterError while the account waits;
// or the error of the hasher or the storage.
func (s *AuthService) ChangePassword(ctx context.Context, principal domain.StaffPrincipal, current, next string) (Tokens, error) {
	if err := domain.CheckPassword(next); err != nil {
		return Tokens{}, &domain.ValidationError{Fields: []domain.FieldError{{Field: "new_password", Reason: err.Error()}}}
	}
	staff, err := s.deps.Staff.ByID(ctx, principal.StaffID)
	if err != nil {
		return Tokens{}, err
	}
	if err := s.checkPassword(ctx, &staff, current); errors.Is(err, errBadCredentials) {
		return Tokens{}, wrongCurrentPassword()
	} else if err != nil {
		return Tokens{}, err
	}
	hash, err := s.deps.Hasher.Hash(ctx, next)
	if err != nil {
		return Tokens{}, fmt.Errorf("hash the new password of staff %s: %w", staff.ID, err)
	}

	var tokens Tokens
	err = s.deps.Unit.WithinTx(ctx, func(ctx context.Context) error {
		if err := s.lockCheckedAccount(ctx, staff); errors.Is(err, errBadCredentials) {
			return wrongCurrentPassword()
		} else if err != nil {
			return err
		}
		now := s.deps.Clock.Now()
		if err := s.deps.Staff.SetPassword(ctx, staff.ID, hash, now); err != nil {
			return err
		}
		if err := s.deps.Sessions.RevokeAllForStaff(ctx, staff.ID, now); err != nil {
			return err
		}
		family, err := newID()
		if err != nil {
			return err
		}
		tokens, err = s.openSession(ctx, staff.ID, domain.SessionFamilyID(family), now, now)
		return err
	})
	if err != nil {
		return Tokens{}, fmt.Errorf("change the password of staff %s: %w", staff.ID, err)
	}
	return tokens, nil
}

// openSession stores a new refresh token of a sign-in and signs an access
// token for it. Neither outlives SignInLifetime from the sign-in.
//
// ctx carries the caller's transaction. staffID is the member, family the
// sign-in, signedInAt when it began, now the time. It returns the tokens,
// or the error of the storage or of the signature.
func (s *AuthService) openSession(ctx context.Context, staffID domain.StaffID, family domain.SessionFamilyID, signedInAt, now time.Time) (Tokens, error) {
	id, err := newID()
	if err != nil {
		return Tokens{}, err
	}
	refresh, hash := newSecret()
	session := domain.Session{
		ID:               domain.SessionID(id),
		StaffID:          staffID,
		Family:           family,
		RefreshTokenHash: hash,
		SignedInAt:       signedInAt,
		ExpiresAt:        earliest(now.Add(RefreshTokenTTL), signedInAt.Add(SignInLifetime)),
		CreatedAt:        now,
	}
	// The sign-in is checked at every request, so an access token stops
	// working with it anyway; its expiry says so.
	accessExpiresAt := earliest(now.Add(AccessTokenTTL), session.ExpiresAt)
	if err := s.deps.Sessions.Create(ctx, session); err != nil {
		return Tokens{}, err
	}
	access, err := s.deps.Tokens.Issue(domain.AccessClaims{
		Audience:  domain.AudienceStaff,
		Subject:   string(staffID),
		Family:    family,
		IssuedAt:  now,
		ExpiresAt: accessExpiresAt,
	})
	if err != nil {
		return Tokens{}, err
	}
	return Tokens{
		IssuedAt:         now,
		AccessToken:      access,
		AccessExpiresAt:  accessExpiresAt,
		RefreshToken:     refresh,
		RefreshExpiresAt: session.ExpiresAt,
	}, nil
}

// earliest returns the earlier of a and b.
func earliest(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}
