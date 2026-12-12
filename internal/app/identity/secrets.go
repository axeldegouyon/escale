// Package identity holds the use cases of staff accounts, roles and
// sessions (US-08): signing in and out, refreshing and checking tokens,
// setting up the first administrator, and managing the staff accounts.
package identity

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"time"

	"github.com/google/uuid"
)

// Lifetimes of the credentials.
const (
	// AccessTokenTTL is the lifetime of an access token. It is short because
	// an access token is not stored and works until it expires; the account
	// and the sign-in are checked at every request all the same.
	AccessTokenTTL = 15 * time.Minute
	// RefreshTokenTTL is the lifetime of a refresh token. Each refresh gives
	// a new one, so a staff member who uses Escale at least once a week
	// stays signed in, up to SignInLifetime.
	RefreshTokenTTL = 7 * 24 * time.Hour
	// SignInLifetime bounds a sign-in from the moment it began: no refresh
	// extends it further, so a stolen refresh token, even one kept in use,
	// stops working by then, and the member signs in again.
	SignInLifetime = 30 * 24 * time.Hour
	// SetupLinkTTL is the lifetime of the setup link of the first
	// administrator.
	SetupLinkTTL = 24 * time.Hour
	// InvitationTTL is the lifetime of an invitation link.
	InvitationTTL = 7 * 24 * time.Hour
)

// secretSize is the number of random bytes of a refresh token or a link
// token: 256 bits, which no one can guess.
const secretSize = 32

// secretLength is the length of a token in base64url without padding.
var secretLength = base64.RawURLEncoding.EncodedLen(secretSize)

// newSecret returns a new random token and its SHA-256, the only form
// stored. A fast hash is enough for 256 random bits; slow hashes are for
// passwords, which people choose.
func newSecret() (string, []byte) {
	raw := make([]byte, secretSize)
	_, _ = rand.Read(raw) // crypto/rand.Read never returns an error.
	token := base64.RawURLEncoding.EncodeToString(raw)
	return token, hashSecret(token)
}

// hashSecret returns the SHA-256 of a token.
func hashSecret(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

// isSecretShaped reports whether token has the form newSecret gives, so a
// token of another form is refused without a database query.
func isSecretShaped(token string) bool {
	if len(token) != secretLength {
		return false
	}
	_, err := base64.RawURLEncoding.DecodeString(token)
	return err == nil
}

// newID returns a new UUIDv7, ordered by time, in its text form.
//
// It returns an error when the random source fails.
func newID() (string, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return "", fmt.Errorf("generate an ID: %w", err)
	}
	return id.String(), nil
}
