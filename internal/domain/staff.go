package domain

import (
	"errors"
	"fmt"
	"net/mail"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Staff members are the support team: administrators, who set Escale up
// and manage the other accounts, and agents, who answer tickets (US-08).
// They sign in with an email address and a password.

// Bounds of the staff fields. api/openapi.yaml states the same values, and
// the staff_users migration the same name and email bounds; a test keeps the
// contract in step.
const (
	// MaxEmailLength is the length of the longest email address (RFC 5321).
	MaxEmailLength = 254
	// MaxStaffNameLength is the length of the longest name, in characters.
	MaxStaffNameLength = 100
	// MinPasswordLength is the length of the shortest password, in
	// characters. Length is the one rule: no composition rule, as NIST
	// SP 800-63B advises.
	MinPasswordLength = 12
	// MaxPasswordLength is the length of the longest password, in
	// characters; it bounds the work of hashing one.
	MaxPasswordLength = 128
)

// Sign-in throttling: from the fifth failed sign-in in a row, the account
// waits before the next attempt, one minute at first, then twice as long
// after each new failure, up to an hour. A successful sign-in starts over.
const (
	// LoginFailuresBeforeWait is the number of failures in a row that
	// starts the waits.
	LoginFailuresBeforeWait = 5
	// FirstLoginWait is the wait after the LoginFailuresBeforeWait-th failure.
	FirstLoginWait = time.Minute
	// MaxLoginWait is the longest wait.
	MaxLoginWait = time.Hour
)

// StaffID identifies a staff member: a UUID in its text form.
type StaffID string

// Role is what a staff member may do.
type Role string

// The roles of staff members.
const (
	// RoleAdmin sets Escale up and manages the staff accounts.
	RoleAdmin Role = "admin"
	// RoleAgent answers tickets.
	RoleAgent Role = "agent"
)

// Permission names an operation that only some roles may perform.
type Permission string

// The permissions checked by the services. Each story adds those it needs.
const (
	// PermissionManageStaff lets a staff member list, create, change and
	// deactivate staff accounts and issue their invitations.
	PermissionManageStaff Permission = "staff.manage"
)

// rolePermissions lists what each role may do. A new permission is a new
// entry; a role absent from the map may do nothing.
var rolePermissions = map[Role][]Permission{
	RoleAdmin: {PermissionManageStaff},
	RoleAgent: {},
}

// ParseRole returns the role named s.
//
// It returns an error saying which roles exist when s names none.
func ParseRole(s string) (Role, error) {
	role := Role(s)
	if _, ok := rolePermissions[role]; !ok {
		return "", errors.New("must be admin or agent")
	}
	return role, nil
}

// Can reports whether the role grants permission.
func (r Role) Can(permission Permission) bool {
	return slices.Contains(rolePermissions[r], permission)
}

// SessionFamilyID identifies a sign-in: the chain of refresh tokens that
// replace one another from one sign-in, and the access tokens they give.
type SessionFamilyID string

// StaffPrincipal is the signed-in staff member a request acts for, as the
// authentication found them: their role is the current one, read at every
// request, not the one they had when they signed in.
type StaffPrincipal struct {
	// StaffID identifies the staff member.
	StaffID StaffID
	// Role is the staff member's current role.
	Role Role
	// Family is the sign-in the request's access token belongs to.
	Family SessionFamilyID
}

// Authorize checks that principal may perform the operations permission
// covers. Services call it first in every operation that needs one, so
// that authorization never depends on the client (US-08).
//
// It returns an error wrapping ErrForbidden, or nil.
func Authorize(principal StaffPrincipal, permission Permission) error {
	if !principal.Role.Can(permission) {
		return fmt.Errorf("staff %s with role %s lacks %s: %w", principal.StaffID, principal.Role, permission, ErrForbidden)
	}
	return nil
}

// StaffUser is a staff account.
type StaffUser struct {
	// ID identifies the account.
	ID StaffID
	// Email is the sign-in address, normalized by NormalizeEmail.
	Email string
	// Name is how the member appears to customers and colleagues.
	Name string
	// Role is what the member may do.
	Role Role
	// Language is the member's language, for the admin app and emails.
	Language Language
	// PasswordHash is the password, hashed by a PasswordHasher; empty while
	// the account waits for its invitation to be accepted.
	PasswordHash string
	// Active is false for a deactivated account, which cannot sign in.
	Active bool
	// FailedLogins counts the failed sign-ins in a row.
	FailedLogins int
	// LockedUntil is when the next sign-in attempt is allowed; zero when it
	// is allowed now.
	LockedUntil time.Time
	// PasswordChangedAt is when the password was last set; zero before.
	PasswordChangedAt time.Time
	// LastLoginAt is the time of the last successful sign-in; zero before.
	LastLoginAt time.Time
	// CreatedAt and UpdatedAt are when the account was created and last changed.
	CreatedAt time.Time
	UpdatedAt time.Time
}

// CanSignIn reports whether the account is active and has a password.
func (s StaffUser) CanSignIn() bool {
	return s.Active && s.PasswordHash != ""
}

// LoginWait returns how long the account must still wait, at now, before
// the next sign-in attempt; zero when it may try now.
func (s StaffUser) LoginWait(now time.Time) time.Duration {
	if s.LockedUntil.After(now) {
		return s.LockedUntil.Sub(now)
	}
	return 0
}

// NextLoginAttempt counts one more sign-in attempt that may fail, before
// its password is checked: counting first means that attempts sent at the
// same time cannot all slip in before the wait starts.
//
// failures is the number of failed sign-ins in a row so far; now is the
// time of the attempt. It returns the new count, and the time until which
// the next attempt must wait, zero when it need not.
func NextLoginAttempt(failures int, now time.Time) (int, time.Time) {
	count := failures + 1
	if count < LoginFailuresBeforeWait {
		return count, time.Time{}
	}
	wait := MaxLoginWait
	// From the threshold, the wait doubles at each failure; past 2^6 it is
	// over the maximum anyway, which also keeps the shift from overflowing.
	if doublings := count - LoginFailuresBeforeWait; doublings < 7 {
		wait = min(FirstLoginWait<<doublings, MaxLoginWait)
	}
	return count, now.Add(wait)
}

// Language is a language Escale speaks: an ISO 639-1 code.
type Language string

// supportedLanguages are the languages of Escale's translations.
var supportedLanguages = []Language{"en", "fr"}

// DefaultLanguage is the language of a staff member who sets none.
const DefaultLanguage Language = "en"

// ParseLanguage returns the language whose code is s.
//
// It returns an error listing the supported codes when s is not one.
func ParseLanguage(s string) (Language, error) {
	language := Language(s)
	if !slices.Contains(supportedLanguages, language) {
		return "", errors.New("must be en or fr")
	}
	return language, nil
}

// NormalizeEmail checks a staff email address and returns it in the one
// form stored: without surrounding spaces and in lowercase, so the same
// address always finds the same account.
//
// s is the address as typed. It returns the normalized address, or an error
// saying what a valid one is; the error never quotes s.
func NormalizeEmail(s string) (string, error) {
	email := strings.ToLower(strings.TrimSpace(s))
	address, err := mail.ParseAddress(email)
	if err != nil || address.Name != "" || address.Address != email || len(email) > MaxEmailLength {
		return "", fmt.Errorf("must be an email address of at most %d characters, such as name@example.com", MaxEmailLength)
	}
	return email, nil
}

// NormalizeStaffName checks a staff member's name and returns it without
// surrounding spaces.
//
// s is the name as typed. It returns the name, or an error saying what a
// valid one is.
func NormalizeStaffName(s string) (string, error) {
	name := strings.TrimSpace(s)
	if name == "" || utf8.RuneCountInString(name) > MaxStaffNameLength || strings.ContainsFunc(name, unicode.IsControl) {
		return "", fmt.Errorf("must be 1 to %d characters, without control characters", MaxStaffNameLength)
	}
	return name, nil
}

// CheckPassword checks that a new password may be used.
//
// It returns an error saying what a valid password is, or nil.
func CheckPassword(password string) error {
	length := utf8.RuneCountInString(password)
	if !utf8.ValidString(password) || length < MinPasswordLength || length > MaxPasswordLength {
		return fmt.Errorf("must be %d to %d characters", MinPasswordLength, MaxPasswordLength)
	}
	return nil
}
