package aesgcm

import (
	"bytes"
	"encoding/hex"
	"errors"
	"sync"
	"testing"

	"github.com/axeldegouyon/escale/internal/domain"
)

// testKey returns a master key whose bytes all equal fill.
func testKey(fill byte) []byte {
	return bytes.Repeat([]byte{fill}, MasterKeySize)
}

// newBox returns a SecretBox for the keys, failing t on an error.
func newBox(t *testing.T, current []byte, previous ...[]byte) *SecretBox {
	t.Helper()
	box, err := NewSecretBox(current, previous...)
	if err != nil {
		t.Fatalf("NewSecretBox() error = %v", err)
	}
	return box
}

// seal seals plaintext with box, failing t on an error.
func seal(t *testing.T, box *SecretBox, plaintext string) domain.Encrypted {
	t.Helper()
	sealed, err := box.Seal([]byte(plaintext))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	return sealed
}

func TestOpenReturnsWhatSealEncrypted(t *testing.T) {
	box := newBox(t, testKey(1))
	for _, plaintext := range []string{"", "x", "sk-live-0123456789abcdef", string(bytes.Repeat([]byte("long secret "), 1000))} {
		sealed := seal(t, box, plaintext)
		if len(sealed) != len(plaintext)+Overhead {
			t.Errorf("sealed length = %d, want %d", len(sealed), len(plaintext)+Overhead)
		}
		opened, err := box.Open(sealed)
		if err != nil {
			t.Fatalf("Open() error = %v", err)
		}
		if string(opened) != plaintext {
			t.Errorf("Open() = %q, want %q", opened, plaintext)
		}
	}
}

// US-02: what is stored is ciphertext only, different at every seal.
func TestSealedValueHidesThePlaintext(t *testing.T) {
	box := newBox(t, testKey(1))
	const plaintext = "sk-live-0123456789abcdef"

	first := seal(t, box, plaintext)
	second := seal(t, box, plaintext)

	for _, sealed := range []domain.Encrypted{first, second} {
		if bytes.Contains(sealed, []byte(plaintext)) || bytes.Contains(sealed, []byte(plaintext[:8])) {
			t.Errorf("sealed value contains the plaintext: %x", []byte(sealed))
		}
	}
	if bytes.Equal(first, second) {
		t.Error("two seals of the same plaintext are equal, want a fresh nonce each time")
	}
}

func TestOpenRejectsAModifiedValue(t *testing.T) {
	box := newBox(t, testKey(1))
	sealed := seal(t, box, "sk-live-0123456789abcdef")

	for i := range sealed {
		modified := bytes.Clone(sealed)
		modified[i] ^= 0x01
		opened, err := box.Open(modified)
		if err == nil {
			t.Fatalf("Open() accepted a value with byte %d changed", i)
		}
		if opened != nil {
			t.Errorf("Open() returned data with byte %d changed", i)
		}
		if !errors.Is(err, ErrCorrupt) && !errors.Is(err, ErrUnknownKey) {
			t.Errorf("byte %d changed: Open() error = %v, want ErrCorrupt or ErrUnknownKey", i, err)
		}
	}
}

func TestOpenRejectsTruncatedOrExtendedValues(t *testing.T) {
	box := newBox(t, testKey(1))
	sealed := seal(t, box, "secret")

	for n := 0; n < len(sealed); n++ {
		if _, err := box.Open(sealed[:n]); !errors.Is(err, ErrCorrupt) {
			t.Errorf("Open() of the first %d bytes: error = %v, want ErrCorrupt", n, err)
		}
	}
	if _, err := box.Open(append(bytes.Clone(sealed), 0)); !errors.Is(err, ErrCorrupt) {
		t.Errorf("Open() of an extended value: error = %v, want ErrCorrupt", err)
	}
}

func TestOpenRejectsAValueSealedWithAnotherKey(t *testing.T) {
	sealed := seal(t, newBox(t, testKey(1)), "secret")

	_, err := newBox(t, testKey(2)).Open(sealed)

	if !errors.Is(err, ErrUnknownKey) {
		t.Errorf("Open() error = %v, want ErrUnknownKey", err)
	}
}

// US-02: during a rotation, the new key seals and the previous one still opens.
func TestRotationKeepsPreviousValuesReadable(t *testing.T) {
	oldKey, newKey := testKey(1), testKey(2)
	sealedBefore := seal(t, newBox(t, oldKey), "sealed before the rotation")
	rotating := newBox(t, newKey, oldKey)

	opened, err := rotating.Open(sealedBefore)
	if err != nil || string(opened) != "sealed before the rotation" {
		t.Fatalf("Open() of a value sealed with the previous key = %q, %v", opened, err)
	}

	sealedDuring := seal(t, rotating, "sealed during the rotation")
	if !bytes.HasPrefix(sealedDuring, rotating.CurrentPrefix()) {
		t.Error("a value sealed during the rotation does not use the new key")
	}
	if _, err := newBox(t, oldKey).Open(sealedDuring); !errors.Is(err, ErrUnknownKey) {
		t.Errorf("the previous key alone opened a value sealed during the rotation: %v", err)
	}
}

// US-02: once resealed, values open with the new key alone.
func TestResealMovesAValueToTheCurrentKey(t *testing.T) {
	oldKey, newKey := testKey(1), testKey(2)
	sealed := seal(t, newBox(t, oldKey), "secret")
	rotating := newBox(t, newKey, oldKey)

	resealed, err := rotating.Reseal(sealed)
	if err != nil {
		t.Fatalf("Reseal() error = %v", err)
	}

	if !bytes.HasPrefix(resealed, rotating.CurrentPrefix()) || bytes.HasPrefix(sealed, rotating.CurrentPrefix()) {
		t.Error("CurrentPrefix() does not tell the resealed value from the original")
	}
	opened, err := newBox(t, newKey).Open(resealed)
	if err != nil || string(opened) != "secret" {
		t.Errorf("the new key alone opens the resealed value as %q, %v; want \"secret\"", opened, err)
	}
	if _, err := rotating.Reseal(seal(t, newBox(t, testKey(3)), "x")); !errors.Is(err, ErrUnknownKey) {
		t.Errorf("Reseal() of a value sealed with an unknown key: error = %v, want ErrUnknownKey", err)
	}
}

func TestNewSecretBoxRejectsBadKeys(t *testing.T) {
	tests := []struct {
		name     string
		current  []byte
		previous [][]byte
	}{
		{"empty key", nil, nil},
		{"short key", make([]byte, MasterKeySize-1), nil},
		{"long key", make([]byte, MasterKeySize+1), nil},
		{"short previous key", testKey(1), [][]byte{make([]byte, 16)}},
		{"previous key equal to the current one", testKey(1), [][]byte{testKey(1)}},
		{"previous key given twice", testKey(1), [][]byte{testKey(2), testKey(2)}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := NewSecretBox(tt.current, tt.previous...); err == nil {
				t.Error("NewSecretBox() succeeded, want an error")
			}
		})
	}
}

func TestNewSecretBoxKeepsNoReferenceToTheKey(t *testing.T) {
	key := testKey(1)
	box := newBox(t, key)
	sealed := seal(t, box, "secret")

	clear(key)

	if opened, err := box.Open(sealed); err != nil || string(opened) != "secret" {
		t.Errorf("Open() after the caller wiped its key = %q, %v", opened, err)
	}
}

// A value sealed by this release must open in every later one: a change to
// the format or to the key derivation would make every stored secret
// unreadable. The value below was made with the master key 00 01 02 … 1f and
// checked against Node.js crypto (HKDF-SHA256, AES-256-GCM).
func TestOpensValuesSealedByEarlierReleases(t *testing.T) {
	master := make([]byte, MasterKeySize)
	for i := range master {
		master[i] = byte(i)
	}
	sealed, err := hex.DecodeString("014b10ca02c13c765ae9415c52b9db51d044b97aa8048863838fcd7d754e3b766df19794de1c84aad25516df1df1f8b4fab5b4257e312155cb8ec810684fd4")
	if err != nil {
		t.Fatal(err)
	}
	box := newBox(t, master)

	opened, err := box.Open(sealed)

	if err != nil || string(opened) != "sk-escale-compatibility-vector" {
		t.Fatalf("Open() of the version 1 value = %q, %v", opened, err)
	}
	if got := hex.EncodeToString(box.CurrentPrefix()); got != "014b10ca02" {
		t.Errorf("CurrentPrefix() = %s, want 014b10ca02", got)
	}
}

func TestSecretBoxIsSafeForConcurrentUse(t *testing.T) {
	box := newBox(t, testKey(2), testKey(1))
	previous := seal(t, newBox(t, testKey(1)), "previous")
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for range 100 {
				sealed, err := box.Seal([]byte("concurrent"))
				if err != nil {
					t.Errorf("Seal() error = %v", err)
					return
				}
				if opened, err := box.Open(sealed); err != nil || string(opened) != "concurrent" {
					t.Errorf("Open() = %q, %v", opened, err)
					return
				}
				if _, err := box.Reseal(previous); err != nil {
					t.Errorf("Reseal() error = %v", err)
					return
				}
			}
		})
	}
	wg.Wait()
}
