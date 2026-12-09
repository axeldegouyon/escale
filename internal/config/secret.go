package config

import (
	"encoding/json"
	"log/slog"
)

// redacted replaces a secret wherever it would otherwise be printed.
const redacted = "[REDACTED]"

// Secret holds a sensitive value, such as a password or a connection string
// that contains one. It prints, logs and encodes as a fixed placeholder, so a
// secret cannot leak through fmt, log/slog or encoding/json by accident; the
// one place that needs the value calls Reveal.
type Secret struct {
	value string
}

// NewSecret wraps value in a Secret.
//
// value is the sensitive string to protect. It returns the wrapped secret.
func NewSecret(value string) Secret {
	return Secret{value: value}
}

// Reveal returns the protected value. Call it only where the value is used,
// such as when opening a connection, and never to print or log it.
func (s Secret) Reveal() string {
	return s.value
}

// IsZero reports whether the secret holds no value.
func (s Secret) IsZero() bool {
	return s.value == ""
}

// String returns the redaction placeholder instead of the value, for fmt verbs
// such as %s and %v.
func (Secret) String() string {
	return redacted
}

// GoString returns the redaction placeholder instead of the value, for the %#v verb.
func (Secret) GoString() string {
	return redacted
}

// LogValue returns the redaction placeholder, so log/slog never records the value.
func (Secret) LogValue() slog.Value {
	return slog.StringValue(redacted)
}

// MarshalJSON encodes the redaction placeholder instead of the value.
// It returns the JSON string "[REDACTED]" and never fails.
func (Secret) MarshalJSON() ([]byte, error) {
	return json.Marshal(redacted)
}
