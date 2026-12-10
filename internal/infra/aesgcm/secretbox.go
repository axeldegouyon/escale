// Package aesgcm implements the domain's SecretBox with AES-256-GCM, from
// the Go standard library.
//
// A master key is never used directly: HKDF-SHA256 derives from it the
// AES-256 key and a 4-byte key identifier, under labels of their own, so the
// master key can serve other purposes later without reusing a key. A sealed
// value is laid out as:
//
//	version (1 byte) | key identifier (4) | nonce (12) | ciphertext | tag (16)
//
// The version and the key identifier are authenticated with the ciphertext,
// so changing them makes Open fail. The key identifier tells Open which
// configured master key sealed a value, which is what allows a rotation:
// values sealed with a previous key keep opening until they are re-encrypted
// with the current one.
//
// Changing the format or a derivation label makes every stored secret
// unreadable; TestOpensValuesSealedByEarlierReleases guards against it.
package aesgcm

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"errors"
	"fmt"

	"github.com/axeldegouyon/escale/internal/domain"
)

const (
	// MasterKeySize is the length of a master key in bytes.
	MasterKeySize = 32
	// Overhead is how much longer a sealed value is than its plaintext: the
	// version, the key identifier, the nonce and the authentication tag.
	Overhead = headerSize + 12 + 16
)

const (
	// formatVersion is the first byte of every sealed value.
	formatVersion byte = 1
	// keyIDSize is the length of a key identifier in bytes.
	keyIDSize = 4
	// headerSize is the length of the version and the key identifier.
	headerSize = 1 + keyIDSize
	// encryptionKeyLabel and keyIDLabel are the HKDF labels that derive the
	// AES key and the key identifier from a master key.
	encryptionKeyLabel = "escale secretbox v1 encryption key"
	keyIDLabel         = "escale secretbox v1 key identifier"
)

var (
	// ErrUnknownKey reports a value sealed with a master key that is not configured.
	ErrUnknownKey = errors.New("the secret was sealed with a master key that is not configured")
	// ErrCorrupt reports a value that is not a sealed secret, or that was modified.
	ErrCorrupt = errors.New("the sealed secret is corrupt or was modified")
)

// keyID identifies a master key in sealed values without revealing it.
type keyID [keyIDSize]byte

// sealer is one master key, ready to seal and open values.
type sealer struct {
	id   keyID
	aead cipher.AEAD
}

// SecretBox seals with the current master key and opens values sealed with
// the current key or a previous one. It is safe for concurrent use.
type SecretBox struct {
	current sealer
	byID    map[keyID]sealer
}

var _ domain.SecretBox = (*SecretBox)(nil)

// NewSecretBox returns a SecretBox that seals with current and opens the
// values sealed with current or with any of previous.
//
// current and each of previous are master keys of MasterKeySize random
// bytes; the box keeps no reference to them. It returns an error when a key
// has the wrong length or when the same key is given twice.
func NewSecretBox(current []byte, previous ...[]byte) (*SecretBox, error) {
	cur, err := newSealer(current)
	if err != nil {
		return nil, fmt.Errorf("current master key: %w", err)
	}
	box := &SecretBox{current: cur, byID: map[keyID]sealer{cur.id: cur}}
	for i, key := range previous {
		s, err := newSealer(key)
		if err != nil {
			return nil, fmt.Errorf("previous master key %d: %w", i+1, err)
		}
		if _, taken := box.byID[s.id]; taken {
			return nil, fmt.Errorf("previous master key %d: it is the same as another master key", i+1)
		}
		box.byID[s.id] = s
	}
	return box, nil
}

// newSealer derives the AES key and the key identifier of a master key.
//
// masterKey is MasterKeySize random bytes. It returns the sealer, or an
// error when masterKey has another length.
func newSealer(masterKey []byte) (sealer, error) {
	if len(masterKey) != MasterKeySize {
		return sealer{}, fmt.Errorf("it must be %d bytes, not %d", MasterKeySize, len(masterKey))
	}
	encryptionKey, err := hkdf.Key(sha256.New, masterKey, nil, encryptionKeyLabel, 32)
	if err != nil {
		return sealer{}, fmt.Errorf("derive the encryption key: %w", err)
	}
	// The cipher keeps its own expanded copy of the key.
	defer clear(encryptionKey)
	id, err := hkdf.Key(sha256.New, masterKey, nil, keyIDLabel, keyIDSize)
	if err != nil {
		return sealer{}, fmt.Errorf("derive the key identifier: %w", err)
	}
	block, err := aes.NewCipher(encryptionKey)
	if err != nil {
		return sealer{}, fmt.Errorf("create the AES cipher: %w", err)
	}
	// Random 96-bit nonces are safe for up to 2^32 values per key, far more
	// secrets than an installation stores between two rotations.
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return sealer{}, fmt.Errorf("create the GCM mode: %w", err)
	}
	return sealer{id: keyID(id), aead: aead}, nil
}

// header returns a new copy of the version and key identifier that begin
// the values s seals.
func (s sealer) header() []byte {
	header := make([]byte, headerSize)
	header[0] = formatVersion
	copy(header[1:], s.id[:])
	return header
}

// Seal encrypts plaintext with the current master key under a new random
// nonce.
//
// It returns the sealed value, Overhead bytes longer than plaintext,
// and never fails.
func (b *SecretBox) Seal(plaintext []byte) (domain.Encrypted, error) {
	header := b.current.header()
	sealed := make([]byte, 0, headerSize+b.current.aead.Overhead()+len(plaintext))
	sealed = append(sealed, header...)
	return b.current.aead.Seal(sealed, nil, plaintext, header), nil //nolint:gosec // G407: the AEAD of NewGCMWithRandomNonce draws a random nonce itself and requires this argument to be empty
}

// Open decrypts a value sealed with the current master key or a previous one.
//
// It returns the plaintext, or ErrUnknownKey when the key that sealed the
// value is not configured, or ErrCorrupt when the value is malformed or was
// modified.
func (b *SecretBox) Open(sealed domain.Encrypted) ([]byte, error) {
	raw := []byte(sealed)
	if len(raw) < headerSize+b.current.aead.Overhead() {
		return nil, ErrCorrupt
	}
	if raw[0] != formatVersion {
		return nil, fmt.Errorf("%w: unknown format version %d", ErrCorrupt, raw[0])
	}
	s, ok := b.byID[keyID(raw[1:headerSize])]
	if !ok {
		return nil, ErrUnknownKey
	}
	plaintext, err := s.aead.Open(nil, nil, raw[headerSize:], raw[:headerSize])
	if err != nil {
		return nil, ErrCorrupt
	}
	return plaintext, nil
}

// Reseal decrypts a value and encrypts its plaintext again with the current
// master key, to move it off a previous key after a rotation. The plaintext
// is wiped from memory once sealed.
//
// It returns the new sealed value, or the error of Open.
func (b *SecretBox) Reseal(sealed domain.Encrypted) (domain.Encrypted, error) {
	plaintext, err := b.Open(sealed)
	if err != nil {
		return nil, err
	}
	defer clear(plaintext)
	return b.Seal(plaintext)
}

// CurrentPrefix returns the bytes that begin every value sealed with the
// current master key, so that stored values can be told apart without
// decrypting them.
func (b *SecretBox) CurrentPrefix() []byte {
	return b.current.header()
}
