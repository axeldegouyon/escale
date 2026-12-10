package domain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

// US-02: ciphertext never reaches the logs or an API response.
func TestEncryptedNeverPrintsItsContent(t *testing.T) {
	sealed := Encrypted("CIPHERTEXT-BYTES")
	wrapped := struct{ Key Encrypted }{Key: sealed}

	var logs bytes.Buffer
	slog.New(slog.NewJSONHandler(&logs, nil)).Info("secret", "key", sealed)

	outputs := map[string]string{
		"%s":   fmt.Sprintf("key=%s", sealed),
		"%v":   fmt.Sprintf("%v", sealed),
		"%+v":  fmt.Sprintf("%+v", wrapped),
		"%#v":  fmt.Sprintf("%#v", sealed),
		"%x":   fmt.Sprintf("%x", sealed),
		"%q":   fmt.Sprintf("%q", sealed),
		"slog": logs.String(),
	}
	for name, out := range outputs {
		if strings.Contains(out, "CIPHERTEXT") || strings.Contains(out, fmt.Sprintf("%x", []byte("CIPHERTEXT"))) {
			t.Errorf("%s output leaks the ciphertext: %s", name, out)
		}
	}
}

func TestEncryptedRefusesJSON(t *testing.T) {
	_, err := json.Marshal(struct{ Key Encrypted }{Key: Encrypted("CIPHERTEXT")})
	if err == nil {
		t.Fatal("json.Marshal() of an Encrypted value succeeded, want an error")
	}
	if strings.Contains(err.Error(), "CIPHERTEXT") {
		t.Errorf("json.Marshal() error leaks the ciphertext: %v", err)
	}
}
