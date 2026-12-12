package hmacjwt

import (
	"bytes"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/axeldegouyon/escale/internal/domain"
)

// now is the time of the tests.
var now = time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)

// newTestTokens returns tokens signed with a key derived from a master key
// made of b.
func newTestTokens(t *testing.T, b byte) *Tokens {
	t.Helper()
	tokens, err := NewTokens(bytes.Repeat([]byte{b}, masterKeySize))
	if err != nil {
		t.Fatalf("NewTokens() error = %v", err)
	}
	return tokens
}

// validClaims are the claims of a staff token issued at now.
func validClaims() domain.AccessClaims {
	return domain.AccessClaims{
		Audience:  domain.AudienceStaff,
		Subject:   "0193c0de-0000-7000-8000-000000000001",
		Family:    "0193c0de-0000-7000-8000-000000000002",
		IssuedAt:  now,
		ExpiresAt: now.Add(15 * time.Minute),
	}
}

func TestIssueThenVerify(t *testing.T) {
	tokens := newTestTokens(t, 1)
	want := validClaims()

	token, err := tokens.Issue(want)
	if err != nil {
		t.Fatalf("Issue() error = %v", err)
	}
	got, err := tokens.Verify(token, domain.AudienceStaff, now.Add(14*time.Minute))
	if err != nil {
		t.Fatalf("Verify() error = %v", err)
	}
	if got != want {
		t.Errorf("Verify() = %+v, want %+v", got, want)
	}
}

func TestVerifyRefusesAnExpiredToken(t *testing.T) {
	tokens := newTestTokens(t, 1)
	token, _ := tokens.Issue(validClaims())

	_, err := tokens.Verify(token, domain.AudienceStaff, now.Add(15*time.Minute+time.Second))
	if !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Verify(expired) = %v, want ErrUnauthenticated", err)
	}
}

func TestVerifyRefusesAnotherAudience(t *testing.T) {
	tokens := newTestTokens(t, 1)
	token, _ := tokens.Issue(validClaims())

	if _, err := tokens.Verify(token, "customer", now); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Verify(other audience) = %v, want ErrUnauthenticated", err)
	}
}

// A token signed with another master key, as after a rotation, is refused.
func TestVerifyRefusesAnotherKey(t *testing.T) {
	token, _ := newTestTokens(t, 1).Issue(validClaims())

	if _, err := newTestTokens(t, 2).Verify(token, domain.AudienceStaff, now); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Verify(other key) = %v, want ErrUnauthenticated", err)
	}
}

func TestVerifyRefusesATamperedToken(t *testing.T) {
	tokens := newTestTokens(t, 1)
	token, _ := tokens.Issue(validClaims())
	parts := strings.Split(token, ".")
	payload, _ := base64.RawURLEncoding.DecodeString(parts[1])
	forged := strings.Replace(string(payload), "000000000001", "000000000009", 1)
	if forged == string(payload) {
		t.Fatal("the payload was not changed")
	}
	parts[1] = base64.RawURLEncoding.EncodeToString([]byte(forged))

	if _, err := tokens.Verify(strings.Join(parts, "."), domain.AudienceStaff, now); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Errorf("Verify(tampered) = %v, want ErrUnauthenticated", err)
	}
}

// The "none" algorithm and any algorithm but HS256 are refused.
func TestVerifyRefusesOtherAlgorithms(t *testing.T) {
	tokens := newTestTokens(t, 1)
	c := claims{RegisteredClaims: jwt.RegisteredClaims{
		Issuer: issuer, Subject: "s", Audience: jwt.ClaimStrings{"staff"},
		IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)),
	}, Family: "f"}

	unsigned, err := jwt.NewWithClaims(jwt.SigningMethodNone, c).SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatalf("sign with none: %v", err)
	}
	hs512, err := jwt.NewWithClaims(jwt.SigningMethodHS512, c).SignedString(tokens.key)
	if err != nil {
		t.Fatalf("sign with HS512: %v", err)
	}
	for name, token := range map[string]string{"none": unsigned, "HS512": hs512} {
		if _, err := tokens.Verify(token, domain.AudienceStaff, now); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("Verify(%s) = %v, want ErrUnauthenticated", name, err)
		}
	}
}

func TestVerifyRefusesMissingClaims(t *testing.T) {
	tokens := newTestTokens(t, 1)
	base := jwt.RegisteredClaims{
		Issuer: issuer, Subject: "s", Audience: jwt.ClaimStrings{"staff"},
		IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)),
	}
	noFamily := claims{RegisteredClaims: base}
	noSubject := claims{RegisteredClaims: base, Family: "f"}
	noSubject.Subject = ""
	noExpiry := claims{RegisteredClaims: base, Family: "f"}
	noExpiry.ExpiresAt = nil
	otherIssuer := claims{RegisteredClaims: base, Family: "f"}
	otherIssuer.Issuer = "someone"

	for name, c := range map[string]claims{"family": noFamily, "subject": noSubject, "expiry": noExpiry, "issuer": otherIssuer} {
		token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(tokens.key)
		if err != nil {
			t.Fatalf("sign: %v", err)
		}
		if _, err := tokens.Verify(token, domain.AudienceStaff, now); !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("Verify(without a valid %s) = %v, want ErrUnauthenticated", name, err)
		}
	}
}

func TestVerifyRefusesGarbage(t *testing.T) {
	tokens := newTestTokens(t, 1)
	for _, token := range []string{"", "a.b.c", "not a token", strings.Repeat("a", 5000)} {
		_, err := tokens.Verify(token, domain.AudienceStaff, now)
		if !errors.Is(err, domain.ErrUnauthenticated) {
			t.Errorf("Verify(%.10q) = %v, want ErrUnauthenticated", token, err)
		}
	}
}

func TestIssueRefusesIncompleteClaims(t *testing.T) {
	tokens := newTestTokens(t, 1)
	c := validClaims()
	c.Family = ""
	if _, err := tokens.Issue(c); err == nil {
		t.Error("Issue(without a family) succeeded, want an error")
	}
}

// The signing key is derived from the master key, never equal to it.
func TestNewTokensDerivesTheKey(t *testing.T) {
	master := bytes.Repeat([]byte{7}, masterKeySize)
	tokens, err := NewTokens(master)
	if err != nil {
		t.Fatalf("NewTokens() error = %v", err)
	}
	if bytes.Equal(tokens.key, master) {
		t.Error("the signing key is the master key")
	}
	if _, err := NewTokens([]byte("short")); err == nil {
		t.Error("NewTokens(short key) succeeded, want an error")
	}
}
