// Package argon2id implements the domain's PasswordHasher with Argon2id,
// from golang.org/x/crypto, the password hash that RFC 9106 and OWASP
// recommend.
//
// A hash is stored in the PHC string format, which names its parameters:
//
//	$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>
//
// so a hash made with other parameters keeps verifying after they change.
package argon2id

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"

	"golang.org/x/crypto/argon2"

	"github.com/axeldegouyon/escale/internal/domain"
)

// Parameters of new hashes: the first set OWASP's Password Storage Cheat
// Sheet gives for Argon2id, 19 MiB of memory and two passes, which takes
// tens of milliseconds and fits a server of 1 GB.
const (
	memoryKiB = 19 * 1024
	passes    = 2
	lanes     = 1
	saltSize  = 16
	keySize   = 32
)

// Bounds on the parameters of a stored hash, so that a damaged or hostile
// hash cannot make one verification take the server's memory or time.
const (
	maxMemoryKiB = 256 * 1024
	maxPasses    = 10
	maxLanes     = 16
	minSaltSize  = 8
	maxSaltSize  = 64
	minKeySize   = 16
	maxKeySize   = 64
)

// maxConcurrency bounds DefaultConcurrency: four hashes at once use about
// 76 MiB.
const maxConcurrency = 4

// ErrMalformedHash reports a stored hash that is not an Argon2id hash in
// the PHC format, or whose parameters are out of bounds.
var ErrMalformedHash = errors.New("the password hash is malformed")

// encoding is the base64 of the PHC format: standard alphabet, no padding.
var encoding = base64.RawStdEncoding

// Hasher hashes and verifies passwords with Argon2id. At most a set number
// of hashes run at once; the other calls wait their turn. It is safe for
// concurrent use.
type Hasher struct {
	turns chan struct{}
	// dummy is a hash of a random password, verified in place of a missing
	// one so that an unknown account costs the same time.
	dummy string
}

var _ domain.PasswordHasher = (*Hasher)(nil)

// DefaultConcurrency returns the number of hashes that may run at once: one
// per processor, up to four.
func DefaultConcurrency() int {
	return max(1, min(runtime.GOMAXPROCS(0), maxConcurrency))
}

// NewHasher returns a hasher that runs at most concurrency hashes at once.
//
// concurrency is at least 1. It returns the hasher, or an error when
// concurrency is below 1.
func NewHasher(concurrency int) (*Hasher, error) {
	if concurrency < 1 {
		return nil, fmt.Errorf("the concurrency must be at least 1, not %d", concurrency)
	}
	h := &Hasher{turns: make(chan struct{}, concurrency)}
	h.dummy = h.hash(rand.Text())
	return h, nil
}

// Hash hashes password with a new random salt, once a turn is free.
//
// It returns the hash in the PHC format, or an error wrapping
// domain.ErrUnavailable when ctx ends before a turn comes.
func (h *Hasher) Hash(ctx context.Context, password string) (string, error) {
	release, err := h.acquire(ctx)
	if err != nil {
		return "", err
	}
	defer release()
	return h.hash(password), nil
}

// Verify reports whether password matches encoded, once a turn is free. An
// empty encoded is checked against a fixed hash and never matches.
//
// It returns an error wrapping domain.ErrUnavailable when ctx ends before a
// turn comes, or ErrMalformedHash when encoded is not a valid hash.
func (h *Hasher) Verify(ctx context.Context, encoded, password string) (bool, error) {
	missing := encoded == ""
	if missing {
		encoded = h.dummy
	}
	p, err := parse(encoded)
	if err != nil {
		return false, err
	}
	release, err := h.acquire(ctx)
	if err != nil {
		return false, err
	}
	defer release()
	key := argon2.IDKey([]byte(password), p.salt, p.passes, p.memoryKiB, p.lanes, uint32(len(p.key))) //nolint:gosec // G115: parse bounds the key size to maxKeySize.
	return subtle.ConstantTimeCompare(key, p.key) == 1 && !missing, nil
}

// acquire waits for a free turn.
//
// It returns the function that frees the turn, or an error wrapping
// domain.ErrUnavailable when ctx ends first.
func (h *Hasher) acquire(ctx context.Context) (func(), error) {
	select {
	case h.turns <- struct{}{}:
		return func() { <-h.turns }, nil
	case <-ctx.Done():
		return nil, fmt.Errorf("wait to hash a password: %w: %w", domain.ErrUnavailable, ctx.Err())
	}
}

// hash hashes password with the current parameters and a new salt.
//
// It returns the hash in the PHC format.
func (h *Hasher) hash(password string) string {
	salt := make([]byte, saltSize)
	_, _ = rand.Read(salt) // crypto/rand.Read never returns an error.
	key := argon2.IDKey([]byte(password), salt, passes, memoryKiB, lanes, keySize)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, memoryKiB, passes, lanes, encoding.EncodeToString(salt), encoding.EncodeToString(key))
}

// params are the parts of a stored hash.
type params struct {
	memoryKiB uint32
	passes    uint32
	lanes     uint8
	salt      []byte
	key       []byte
}

// parse reads a hash in the PHC format.
//
// encoded is the stored hash. It returns its parts, or ErrMalformedHash
// when it is not an Argon2id hash of this version with parameters in bounds.
func parse(encoded string) (params, error) {
	fields := strings.Split(encoded, "$")
	if len(fields) != 6 || fields[0] != "" || fields[1] != "argon2id" || fields[2] != fmt.Sprintf("v=%d", argon2.Version) {
		return params{}, ErrMalformedHash
	}
	var p params
	var memory, iterations, threads uint64
	if n, err := fmt.Sscanf(fields[3], "m=%d,t=%d,p=%d", &memory, &iterations, &threads); err != nil || n != 3 ||
		fields[3] != fmt.Sprintf("m=%d,t=%d,p=%d", memory, iterations, threads) {
		return params{}, ErrMalformedHash
	}
	if memory < 8*threads || memory > maxMemoryKiB || iterations < 1 || iterations > maxPasses || threads < 1 || threads > maxLanes {
		return params{}, ErrMalformedHash
	}
	p.memoryKiB, p.passes, p.lanes = uint32(memory), uint32(iterations), uint8(threads)
	var err error
	if p.salt, err = encoding.DecodeString(fields[4]); err != nil || len(p.salt) < minSaltSize || len(p.salt) > maxSaltSize {
		return params{}, ErrMalformedHash
	}
	if p.key, err = encoding.DecodeString(fields[5]); err != nil || len(p.key) < minKeySize || len(p.key) > maxKeySize {
		return params{}, ErrMalformedHash
	}
	return p, nil
}
