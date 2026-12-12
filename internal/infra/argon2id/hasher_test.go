package argon2id

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/argon2"

	"github.com/axeldegouyon/escale/internal/domain"
)

// newTestHasher returns a hasher that runs one hash at a time.
func newTestHasher(t *testing.T) *Hasher {
	t.Helper()
	h, err := NewHasher(1)
	if err != nil {
		t.Fatalf("NewHasher() error = %v", err)
	}
	return h
}

func TestHashThenVerify(t *testing.T) {
	h := newTestHasher(t)
	ctx := context.Background()

	encoded, err := h.Hash(ctx, "correct horse battery staple")
	if err != nil {
		t.Fatalf("Hash() error = %v", err)
	}
	if !strings.HasPrefix(encoded, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Errorf("Hash() = %q, want the PHC format with the OWASP parameters", encoded)
	}
	if strings.Contains(encoded, "correct horse") {
		t.Error("Hash() holds the password")
	}

	if ok, err := h.Verify(ctx, encoded, "correct horse battery staple"); err != nil || !ok {
		t.Errorf("Verify(right password) = %v, %v, want true", ok, err)
	}
	if ok, err := h.Verify(ctx, encoded, "correct horse battery stapler"); err != nil || ok {
		t.Errorf("Verify(wrong password) = %v, %v, want false", ok, err)
	}
}

func TestHashUsesANewSaltEachTime(t *testing.T) {
	h := newTestHasher(t)

	first, _ := h.Hash(context.Background(), "same password")
	second, _ := h.Hash(context.Background(), "same password")
	if first == second {
		t.Error("two hashes of the same password are equal")
	}
}

// A missing hash costs the same work as a real one, and never matches.
func TestVerifyWithoutAHashNeverMatches(t *testing.T) {
	h := newTestHasher(t)

	ok, err := h.Verify(context.Background(), "", "")
	if err != nil || ok {
		t.Errorf("Verify(no hash) = %v, %v, want false", ok, err)
	}
	ok, err = h.Verify(context.Background(), "", "anything at all")
	if err != nil || ok {
		t.Errorf("Verify(no hash) = %v, %v, want false", ok, err)
	}
}

// Hashes made with other parameters keep verifying.
func TestVerifyReadsTheParametersOfTheHash(t *testing.T) {
	h := newTestHasher(t)
	encoded := hashWith(t, "password", 8192, 1, 2)

	if ok, err := h.Verify(context.Background(), encoded, "password"); err != nil || !ok {
		t.Errorf("Verify() = %v, %v, want true", ok, err)
	}
}

func TestVerifyRefusesAMalformedHash(t *testing.T) {
	h := newTestHasher(t)
	good, _ := h.Hash(context.Background(), "password")
	parts := strings.Split(good, "$")
	salt, key := parts[4], parts[5]

	for name, encoded := range map[string]string{
		"argon2i":            "$argon2i$v=19$m=19456,t=2,p=1$" + salt + "$" + key,
		"old version":        "$argon2id$v=16$m=19456,t=2,p=1$" + salt + "$" + key,
		"too much memory":    "$argon2id$v=19$m=4194304,t=2,p=1$" + salt + "$" + key,
		"too many passes":    "$argon2id$v=19$m=19456,t=1000,p=1$" + salt + "$" + key,
		"zero passes":        "$argon2id$v=19$m=19456,t=0,p=1$" + salt + "$" + key,
		"too many lanes":     "$argon2id$v=19$m=19456,t=2,p=255$" + salt + "$" + key,
		"extra parameter":    "$argon2id$v=19$m=19456,t=2,p=1,x=1$" + salt + "$" + key,
		"bad salt":           "$argon2id$v=19$m=19456,t=2,p=1$!!$" + key,
		"short key":          "$argon2id$v=19$m=19456,t=2,p=1$" + salt + "$AAAA",
		"missing part":       "$argon2id$v=19$m=19456,t=2,p=1$" + salt,
		"bcrypt":             "$2a$10$abcdefghijklmnopqrstuuJ8m9Lw2o1uTpCjq1R8x6P1k5qkCq2bK",
		"not a hash at all":  "password",
		"leading characters": "x$argon2id$v=19$m=19456,t=2,p=1$" + salt + "$" + key,
	} {
		if _, err := h.Verify(context.Background(), encoded, "password"); !errors.Is(err, ErrMalformedHash) {
			t.Errorf("%s: Verify() error = %v, want ErrMalformedHash", name, err)
		}
	}
}

// Hashing costs memory, so calls beyond the concurrency wait, and give up
// when their context ends.
func TestHashWaitsForATurn(t *testing.T) {
	h := newTestHasher(t)
	h.turns <- struct{}{} // The only turn is taken.

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := h.Hash(ctx, "password"); !errors.Is(err, domain.ErrUnavailable) {
		t.Errorf("Hash() without a turn = %v, want ErrUnavailable", err)
	}
	if _, err := h.Verify(ctx, "", "password"); !errors.Is(err, domain.ErrUnavailable) {
		t.Errorf("Verify() without a turn = %v, want ErrUnavailable", err)
	}

	<-h.turns
	if _, err := h.Hash(context.Background(), "password"); err != nil {
		t.Errorf("Hash() once the turn is free = %v", err)
	}
}

func TestNewHasherRefusesNoConcurrency(t *testing.T) {
	if _, err := NewHasher(0); err == nil {
		t.Error("NewHasher(0) succeeded, want an error")
	}
	if n := DefaultConcurrency(); n < 1 || n > maxConcurrency {
		t.Errorf("DefaultConcurrency() = %d, want 1 to %d", n, maxConcurrency)
	}
}

// hashWith hashes password with the given parameters, the way an earlier
// release with other settings would have.
func hashWith(t *testing.T, password string, memory, iterations uint32, threads uint8) string {
	t.Helper()
	salt := []byte("0123456789abcdef")
	key := argon2.IDKey([]byte(password), salt, iterations, memory, threads, keySize)
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s", memory, iterations, threads, encoding.EncodeToString(salt), encoding.EncodeToString(key))
}
