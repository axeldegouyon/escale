// Package hmacjwt implements the domain's AccessTokens as JSON Web Tokens
// signed with HMAC-SHA256 (HS256), through github.com/golang-jwt/jwt.
//
// Only Escale reads its access tokens, so a symmetric key is enough, and it
// never leaves the server. The key is derived from the master key by
// HKDF-SHA256 under a label of its own, so it is never the key that seals
// the stored secrets. Replacing the master key therefore invalidates every
// access token: clients refresh them, since refresh tokens are stored
// hashed and do not depend on the master key.
package hmacjwt

import (
	"crypto/hkdf"
	"crypto/sha256"
	"errors"
	"fmt"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/axeldegouyon/escale/internal/domain"
)

const (
	// signingKeyLabel is the HKDF label that derives the signing key from the
	// master key. Changing it signs every client out once.
	signingKeyLabel = "escale access token v1 signing key"
	// issuer is the iss claim of every token.
	issuer = "escale"
	// masterKeySize is the length of a master key in bytes.
	masterKeySize = 32
)

// claims are the JWT claims of an access token: the registered ones, plus
// the sign-in family as sid (the session ID claim of OpenID Connect).
type claims struct {
	jwt.RegisteredClaims
	Family string `json:"sid"`
}

// Tokens signs and checks access tokens. It is safe for concurrent use.
type Tokens struct {
	key []byte
}

var _ domain.AccessTokens = (*Tokens)(nil)

// NewTokens returns the access tokens signed with a key derived from
// masterKey.
//
// masterKey is the current master key, of 32 random bytes; Tokens keeps no
// reference to it. It returns an error when it has another length.
func NewTokens(masterKey []byte) (*Tokens, error) {
	if len(masterKey) != masterKeySize {
		return nil, fmt.Errorf("the master key must be %d bytes, not %d", masterKeySize, len(masterKey))
	}
	key, err := hkdf.Key(sha256.New, masterKey, nil, signingKeyLabel, sha256.Size)
	if err != nil {
		return nil, fmt.Errorf("derive the access token key: %w", err)
	}
	return &Tokens{key: key}, nil
}

// Issue signs c as a JWT.
//
// It returns the token, or an error when c lacks a subject or a family, or
// when signing fails.
func (t *Tokens) Issue(c domain.AccessClaims) (string, error) {
	if c.Subject == "" || c.Family == "" || c.Audience == "" {
		return "", errors.New("an access token needs a subject, a family and an audience")
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    issuer,
			Subject:   c.Subject,
			Audience:  jwt.ClaimStrings{string(c.Audience)},
			IssuedAt:  jwt.NewNumericDate(c.IssuedAt),
			ExpiresAt: jwt.NewNumericDate(c.ExpiresAt),
		},
		Family: string(c.Family),
	})
	signed, err := token.SignedString(t.key)
	if err != nil {
		return "", fmt.Errorf("sign the access token: %w", err)
	}
	return signed, nil
}

// Verify checks that token is an HS256 JWT signed with this key, issued by
// Escale for audience, with a subject and a family, and not expired at now.
// Any other algorithm, "none" included, is refused.
//
// It returns the claims, or an error wrapping domain.ErrUnauthenticated.
// The error never quotes the token.
func (t *Tokens) Verify(token string, audience domain.Audience, now time.Time) (domain.AccessClaims, error) {
	var c claims
	_, err := jwt.ParseWithClaims(token, &c,
		func(*jwt.Token) (any, error) { return t.key, nil },
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithIssuer(issuer),
		jwt.WithAudience(string(audience)),
		jwt.WithExpirationRequired(),
		jwt.WithIssuedAt(),
		jwt.WithTimeFunc(func() time.Time { return now }),
	)
	if err != nil {
		return domain.AccessClaims{}, fmt.Errorf("access token refused: %w", domain.ErrUnauthenticated)
	}
	if c.Subject == "" || c.Family == "" || c.IssuedAt == nil {
		return domain.AccessClaims{}, fmt.Errorf("access token without a subject, a family or an issue time: %w", domain.ErrUnauthenticated)
	}
	return domain.AccessClaims{
		Audience:  audience,
		Subject:   c.Subject,
		Family:    domain.SessionFamilyID(c.Family),
		IssuedAt:  c.IssuedAt.UTC(),
		ExpiresAt: c.ExpiresAt.UTC(),
	}, nil
}
