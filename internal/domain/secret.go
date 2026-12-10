package domain

import (
	"errors"
	"log/slog"
)

// SecretBox encrypts the secrets Escale stores, such as LLM provider keys,
// mail server passwords and TOTP secrets, so that the database only ever
// holds ciphertext (US-02). It seals with the current master key and opens
// values sealed with the current key or a previous one, so the master key
// can be rotated.
type SecretBox interface {
	// Seal encrypts plaintext with the current master key.
	//
	// It returns the sealed value, which differs at every call even for the
	// same plaintext, or an error when the value cannot be encrypted.
	Seal(plaintext []byte) (Encrypted, error)
	// Open decrypts a value returned by Seal.
	//
	// It returns the plaintext, or an error when the value is malformed, was
	// modified, or was sealed with a master key that is not configured.
	Open(sealed Encrypted) ([]byte, error)
}

// encryptedPlaceholder replaces an encrypted secret wherever it would
// otherwise be printed or logged.
const encryptedPlaceholder = "[ENCRYPTED]"

// errEncryptedInJSON reports an attempt to encode an encrypted secret into
// JSON, which would put it in an API response, a job payload or a JSON column.
var errEncryptedInJSON = errors.New("an encrypted secret is never encoded into JSON: store it in a column of its own")

// Encrypted is a secret sealed by a SecretBox: ciphertext that only a
// SecretBox holding the right master key can open. It is stored as is, in a
// column of its own (see package migrations), and never printed, logged or
// encoded into JSON.
type Encrypted []byte

// String returns a placeholder instead of the ciphertext, for fmt verbs such as %s and %v.
func (Encrypted) String() string {
	return encryptedPlaceholder
}

// GoString returns a placeholder instead of the ciphertext, for the %#v verb.
func (Encrypted) GoString() string {
	return encryptedPlaceholder
}

// LogValue returns a placeholder, so log/slog never records the ciphertext.
func (Encrypted) LogValue() slog.Value {
	return slog.StringValue(encryptedPlaceholder)
}

// MarshalJSON always fails, so an encrypted secret never reaches an API
// response or a JSON document by accident.
//
// It returns an error saying where the secret belongs instead.
func (Encrypted) MarshalJSON() ([]byte, error) {
	return nil, errEncryptedInJSON
}
