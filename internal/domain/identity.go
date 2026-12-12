package domain

import (
	"context"
	"time"
)

// Sign-ins follow one model for every client, Escale's own web apps
// included: a short-lived access token, signed and never stored, sent as a
// bearer token with each request, and a refresh token, stored hashed, that
// gets a new pair of tokens and is replaced at each use. There are no
// cookies, so there is no CSRF surface.

// SessionID identifies one refresh token of a sign-in: a UUID in its text form.
type SessionID string

// Session is one refresh token of a staff sign-in. Each refresh revokes the
// session it used and opens the next one in the same family.
type Session struct {
	// ID identifies the session.
	ID SessionID
	// StaffID is the staff member signed in.
	StaffID StaffID
	// Family is the sign-in the session belongs to.
	Family SessionFamilyID
	// RefreshTokenHash is the SHA-256 of the refresh token; the token
	// itself is never stored.
	RefreshTokenHash []byte
	// SignedInAt is when the sign-in began, the same for every session of
	// the family: no refresh extends a sign-in past a fixed lifetime from it.
	SignedInAt time.Time
	// ExpiresAt is when the refresh token stops working.
	ExpiresAt time.Time
	// ReplacedAt is when a refresh replaced the session; zero when it was
	// not, such as a session revoked by a sign-out.
	ReplacedAt time.Time
	// RevokedAt is when the session was revoked or replaced; zero while it
	// is live.
	RevokedAt time.Time
	// CreatedAt is when the session was opened.
	CreatedAt time.Time
}

// TokenPurpose says what a single-use link does.
type TokenPurpose string

// The purposes of single-use links.
const (
	// PurposeSetup is the link that sets up the first administrator.
	PurposeSetup TokenPurpose = "setup"
	// PurposeInvitation is the link that lets an invited staff member, or
	// one whose password an administrator reset, set their password.
	PurposeInvitation TokenPurpose = "invitation"
)

// OneTimeTokenID identifies a single-use link: a UUID in its text form.
type OneTimeTokenID string

// OneTimeToken is a single-use link sent to a staff member.
type OneTimeToken struct {
	// ID identifies the link.
	ID OneTimeTokenID
	// Purpose says what the link does.
	Purpose TokenPurpose
	// TokenHash is the SHA-256 of the token the link carries; the token
	// itself is never stored.
	TokenHash []byte
	// StaffID is the account the link is for.
	StaffID StaffID
	// ExpiresAt is when the link stops working.
	ExpiresAt time.Time
	// UsedAt is when the link was used; zero before.
	UsedAt time.Time
	// CreatedAt is when the link was made.
	CreatedAt time.Time
}

// Audience names the kind of client an access token is for, so a token
// made for one kind is refused by the other.
type Audience string

// AudienceStaff is the audience of staff access tokens. US-10 adds the
// customers'.
const AudienceStaff Audience = "staff"

// AccessClaims is what an access token states.
type AccessClaims struct {
	// Audience is the kind of client the token is for.
	Audience Audience
	// Subject identifies who signed in, such as a StaffID.
	Subject string
	// Family is the sign-in the token belongs to.
	Family SessionFamilyID
	// IssuedAt and ExpiresAt bound the token's validity.
	IssuedAt  time.Time
	ExpiresAt time.Time
}

// AccessTokens signs and checks access tokens. Only Escale reads them, so
// the key never leaves the server.
type AccessTokens interface {
	// Issue signs claims.
	//
	// It returns the token, or an error when it cannot be signed.
	Issue(claims AccessClaims) (string, error)
	// Verify checks a token's signature, audience and validity at now.
	//
	// It returns the claims, or an error wrapping ErrUnauthenticated when
	// the token is malformed, forged, for another audience or expired.
	Verify(token string, audience Audience, now time.Time) (AccessClaims, error)
}

// PasswordHasher hashes passwords with a slow, salted function, so that a
// copy of the database does not reveal them. Hashing costs memory and time
// on purpose; an implementation bounds how many run at once, and ctx bounds
// the wait for a turn.
type PasswordHasher interface {
	// Hash hashes password with a new random salt.
	//
	// It returns the encoded hash, which names its own parameters, or an
	// error wrapping ErrUnavailable when ctx ends before a turn comes.
	Hash(ctx context.Context, password string) (string, error)
	// Verify reports whether password matches encoded. With an empty
	// encoded, it does the same work against a fixed hash and reports false,
	// so a sign-in to an unknown account takes as long as any other.
	//
	// It returns an error wrapping ErrUnavailable when ctx ends before a
	// turn comes, or another error when encoded is malformed.
	Verify(ctx context.Context, encoded, password string) (bool, error)
}

// StaffRepository stores the staff accounts. Its methods take part in the
// transaction bound to ctx by UnitOfWork.WithinTx, when there is one.
type StaffRepository interface {
	// Create adds an account.
	//
	// It returns an error wrapping ErrConflict when another account has the
	// same email, or the error of the storage.
	Create(ctx context.Context, staff StaffUser) error
	// ByID returns the account id.
	//
	// It returns an error wrapping ErrNotFound when there is none.
	ByID(ctx context.Context, id StaffID) (StaffUser, error)
	// ByIDForUpdate returns the account id, locked until the transaction
	// ends, so that a change to the account, a sign-in and a deactivation
	// made at the same time apply one after the other. A transaction that
	// also counts the administrators calls CountLoginAdmins before it, so
	// that every transaction locks accounts in the same order.
	//
	// It returns an error wrapping ErrNotFound when there is none.
	ByIDForUpdate(ctx context.Context, id StaffID) (StaffUser, error)
	// ByEmail returns the account with a normalized email.
	//
	// It returns an error wrapping ErrNotFound when there is none.
	ByEmail(ctx context.Context, email string) (StaffUser, error)
	// List returns a page of the accounts, oldest first.
	//
	// It returns a *ValidationError on the cursor when page.Cursor was not
	// made by this list, or the error of the storage.
	List(ctx context.Context, page PageRequest) (Page[StaffUser], error)
	// Update saves the name, role, language and active flag of staff, and
	// its UpdatedAt.
	//
	// It returns an error wrapping ErrNotFound when the account is gone.
	Update(ctx context.Context, staff StaffUser) error
	// SetPassword saves a new password hash, set at now, and clears the
	// failed sign-ins.
	//
	// It returns an error wrapping ErrNotFound when the account is gone.
	SetPassword(ctx context.Context, id StaffID, hash string, now time.Time) error
	// CountLoginAttempt records a sign-in attempt before its password is
	// checked: it sets the failed sign-ins to failures and the wait to
	// lockedUntil, only while the account still counts expected failures
	// and has no wait running at now. Attempts sent at the same time
	// therefore count one by one.
	//
	// It returns false when the account changed in between, or the error of
	// the storage.
	CountLoginAttempt(ctx context.Context, id StaffID, expected, failures int, lockedUntil, now time.Time) (bool, error)
	// RecordLogin records a successful sign-in at now: it clears the failed
	// sign-ins and the wait.
	//
	// It returns the error of the storage.
	RecordLogin(ctx context.Context, id StaffID, now time.Time) error
	// CountLoginAdmins counts the active administrators who have a password.
	// Within a transaction, it locks their accounts until the transaction
	// ends, always in the same order, so that two changes made at the same
	// time cannot each remove a different last administrator.
	//
	// It returns the count, or the error of the storage.
	CountLoginAdmins(ctx context.Context) (int, error)
}

// SessionRepository stores the refresh tokens of staff sign-ins. Its methods
// take part in the transaction bound to ctx, when there is one.
type SessionRepository interface {
	// Create adds a session.
	//
	// It returns the error of the storage.
	Create(ctx context.Context, session Session) error
	// ByRefreshTokenHash returns the session of a refresh token, locked
	// until the transaction ends, so that one token is refreshed once.
	//
	// It returns an error wrapping ErrNotFound when there is none.
	ByRefreshTokenHash(ctx context.Context, hash []byte) (Session, error)
	// Replace records that a refresh replaced one session at now, which
	// revokes it. A session already revoked or replaced keeps its first
	// dates.
	//
	// It returns the error of the storage.
	Replace(ctx context.Context, id SessionID, now time.Time) error
	// RevokeFamily revokes, at now, every live session of a sign-in.
	//
	// It returns the error of the storage.
	RevokeFamily(ctx context.Context, family SessionFamilyID, now time.Time) error
	// RevokeAllForStaff revokes, at now, every live session of a staff member.
	//
	// It returns the error of the storage.
	RevokeAllForStaff(ctx context.Context, id StaffID, now time.Time) error
	// DeleteExpiredForStaff removes the sessions of a staff member that
	// expired before now.
	//
	// It returns the error of the storage.
	DeleteExpiredForStaff(ctx context.Context, id StaffID, now time.Time) error
	// LiveStaffRole returns the current role of a staff member whose
	// account is active and whose sign-in family has a live session at now.
	//
	// It returns an error wrapping ErrNotFound when the account is gone or
	// inactive, or the sign-in was revoked or expired.
	LiveStaffRole(ctx context.Context, id StaffID, family SessionFamilyID, now time.Time) (Role, error)
}

// OneTimeTokenRepository stores single-use links. Its methods take part in
// the transaction bound to ctx, when there is one.
type OneTimeTokenRepository interface {
	// Create adds a link.
	//
	// It returns the error of the storage.
	Create(ctx context.Context, token OneTimeToken) error
	// ByHash returns the link with a token hash, locked until the
	// transaction ends, so that a link is used once.
	//
	// It returns an error wrapping ErrNotFound when there is none.
	ByHash(ctx context.Context, hash []byte) (OneTimeToken, error)
	// MarkUsed records that a link was used at now.
	//
	// It returns the error of the storage.
	MarkUsed(ctx context.Context, id OneTimeTokenID, now time.Time) error
	// DeleteUnusedForStaff removes the links of a staff member not used yet,
	// so a new link replaces the older ones.
	//
	// It returns the error of the storage.
	DeleteUnusedForStaff(ctx context.Context, id StaffID) error
	// DeleteUnusedByPurpose removes every link of purpose not used yet,
	// whoever it is for, so a new setup link replaces those made for
	// another email.
	//
	// It returns the error of the storage.
	DeleteUnusedByPurpose(ctx context.Context, purpose TokenPurpose) error
}
