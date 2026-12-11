package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

const (
	validDatabaseURL = "postgres://escale:s3cret-pw@db:5432/escale?sslmode=disable"
	// Master keys in hexadecimal, as an operator writes them.
	masterKeyHex   = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
	previousKeyHex = "a0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebf"
	olderKeyHex    = "c0c1c2c3c4c5c6c7c8c9cacbcccdcecfd0d1d2d3d4d5d6d7d8d9dadbdcdddedf"
)

// env returns a getenv function backed by vars.
func env(vars map[string]string) func(string) string {
	return func(name string) string { return vars[name] }
}

// validVars returns the required variables with valid values, overridden or
// completed by extra.
func validVars(extra map[string]string) map[string]string {
	vars := map[string]string{
		EnvDatabaseURL: validDatabaseURL,
		EnvMasterKey:   masterKeyHex,
	}
	for name, value := range extra {
		vars[name] = value
	}
	return vars
}

// rawKey returns the bytes a hexadecimal test key decodes to, as a string.
func rawKey(t *testing.T, hexKey string) string {
	t.Helper()
	key, ok := parseMasterKey(hexKey)
	if !ok {
		t.Fatalf("test key %q does not decode", hexKey)
	}
	return key.Reveal()
}

func TestLoadAppliesDefaults(t *testing.T) {
	cfg, err := Load(env(validVars(nil)))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if got := cfg.DatabaseURL.Reveal(); got != validDatabaseURL {
		t.Errorf("DatabaseURL = %q, want %q", got, validDatabaseURL)
	}
	if cfg.HTTPAddr != DefaultHTTPAddr {
		t.Errorf("HTTPAddr = %q, want %q", cfg.HTTPAddr, DefaultHTTPAddr)
	}
	if cfg.LogLevel != DefaultLogLevel {
		t.Errorf("LogLevel = %v, want %v", cfg.LogLevel, DefaultLogLevel)
	}
	if len(cfg.PreviousMasterKeys) != 0 {
		t.Errorf("PreviousMasterKeys has %d keys, want none", len(cfg.PreviousMasterKeys))
	}
	if cfg.MetricsAddr != "" {
		t.Errorf("MetricsAddr = %q, want empty: the metrics are off by default", cfg.MetricsAddr)
	}
}

func TestLoadReadsOptionalVariables(t *testing.T) {
	cfg, err := Load(env(validVars(map[string]string{
		EnvHTTPAddr:           "127.0.0.1:9000",
		EnvMetricsAddr:        "127.0.0.1:9090",
		EnvLogLevel:           "DEBUG",
		EnvPreviousMasterKeys: previousKeyHex + " , " + strings.ToUpper(olderKeyHex),
	})))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.HTTPAddr != "127.0.0.1:9000" {
		t.Errorf("HTTPAddr = %q, want 127.0.0.1:9000", cfg.HTTPAddr)
	}
	if cfg.LogLevel != slog.LevelDebug {
		t.Errorf("LogLevel = %v, want DEBUG", cfg.LogLevel)
	}
	if cfg.MetricsAddr != "127.0.0.1:9090" {
		t.Errorf("MetricsAddr = %q, want 127.0.0.1:9090", cfg.MetricsAddr)
	}
	if len(cfg.PreviousMasterKeys) != 2 ||
		cfg.PreviousMasterKeys[0].Reveal() != rawKey(t, previousKeyHex) ||
		cfg.PreviousMasterKeys[1].Reveal() != rawKey(t, olderKeyHex) {
		t.Errorf("PreviousMasterKeys do not hold the two listed keys, in order")
	}
}

// US-02: the master key is decoded to the 32 bytes the cipher needs.
func TestLoadDecodesTheMasterKey(t *testing.T) {
	cfg, err := Load(env(validVars(nil)))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	key := []byte(cfg.MasterKey.Reveal())
	if len(key) != masterKeySize {
		t.Fatalf("MasterKey has %d bytes, want %d", len(key), masterKeySize)
	}
	for i, b := range key {
		if b != byte(i) {
			t.Fatalf("MasterKey byte %d = %#x, want %#x", i, b, i)
		}
	}
}

func TestLoadNamesMissingDatabaseURL(t *testing.T) {
	_, err := Load(env(map[string]string{EnvMasterKey: masterKeyHex}))
	if err == nil {
		t.Fatal("Load() succeeded without a database URL")
	}
	var varErr *VariableError
	if !errors.As(err, &varErr) || varErr.Name != EnvDatabaseURL {
		t.Fatalf("Load() error = %v, want a *VariableError naming %s", err, EnvDatabaseURL)
	}
}

// US-02: a missing required variable is named.
func TestLoadNamesMissingMasterKey(t *testing.T) {
	_, err := Load(env(map[string]string{EnvDatabaseURL: validDatabaseURL}))
	if err == nil {
		t.Fatal("Load() succeeded without a master key")
	}
	var varErr *VariableError
	if !errors.As(err, &varErr) || varErr.Name != EnvMasterKey {
		t.Fatalf("Load() error = %v, want a *VariableError naming %s", err, EnvMasterKey)
	}
	if !strings.Contains(err.Error(), "openssl rand -hex 32") {
		t.Errorf("Load() error = %q, want it to say how to generate a key", err)
	}
}

func TestLoadRejectsInvalidValues(t *testing.T) {
	tests := []struct {
		name     string
		vars     map[string]string
		variable string
	}{
		{"database URL with another scheme", validVars(map[string]string{EnvDatabaseURL: "mysql://u:p@db/escale"}), EnvDatabaseURL},
		{"database URL that is not a URL", validVars(map[string]string{EnvDatabaseURL: "postgres://u:p@db:port with space/x"}), EnvDatabaseURL},
		{"listen address without port", validVars(map[string]string{EnvHTTPAddr: "localhost"}), EnvHTTPAddr},
		{"listen address with port out of range", validVars(map[string]string{EnvHTTPAddr: ":70000"}), EnvHTTPAddr},
		{"unknown log level", validVars(map[string]string{EnvLogLevel: "verbose"}), EnvLogLevel},
		{"metrics address without port", validVars(map[string]string{EnvMetricsAddr: "localhost"}), EnvMetricsAddr},
		{"metrics on the default public port", validVars(map[string]string{EnvMetricsAddr: "127.0.0.1:8080"}), EnvMetricsAddr},
		{"metrics on the configured public port", validVars(map[string]string{EnvHTTPAddr: ":9000", EnvMetricsAddr: ":9000"}), EnvMetricsAddr},
		{"master key too short", validVars(map[string]string{EnvMasterKey: masterKeyHex[:62]}), EnvMasterKey},
		{"master key too long", validVars(map[string]string{EnvMasterKey: masterKeyHex + "20"}), EnvMasterKey},
		{"master key not hexadecimal", validVars(map[string]string{EnvMasterKey: strings.Repeat("zz", 32)}), EnvMasterKey},
		{"master key in base64", validVars(map[string]string{EnvMasterKey: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="}), EnvMasterKey},
		{"previous key malformed", validVars(map[string]string{EnvPreviousMasterKeys: previousKeyHex + ",abc"}), EnvPreviousMasterKeys},
		{"previous key list with an empty item", validVars(map[string]string{EnvPreviousMasterKeys: previousKeyHex + ",,"}), EnvPreviousMasterKeys},
		{"previous key equal to the master key", validVars(map[string]string{EnvPreviousMasterKeys: masterKeyHex}), EnvPreviousMasterKeys},
		{"previous key listed twice", validVars(map[string]string{EnvPreviousMasterKeys: previousKeyHex + "," + strings.ToUpper(previousKeyHex)}), EnvPreviousMasterKeys},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Load(env(tt.vars))
			if err == nil {
				t.Fatal("Load() succeeded, want an error")
			}
			var varErr *VariableError
			if !errors.As(err, &varErr) || varErr.Name != tt.variable {
				t.Errorf("Load() error = %q, want a *VariableError naming %s", err, tt.variable)
			}
		})
	}
}

// Port 0 picks a free port for each listener, so both may ask for it.
func TestLoadAcceptsPortZeroForBothListeners(t *testing.T) {
	cfg, err := Load(env(validVars(map[string]string{EnvHTTPAddr: "127.0.0.1:0", EnvMetricsAddr: "127.0.0.1:0"})))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.MetricsAddr != "127.0.0.1:0" {
		t.Errorf("MetricsAddr = %q, want 127.0.0.1:0", cfg.MetricsAddr)
	}
}

func TestLoadNamesTheFaultyPreviousKey(t *testing.T) {
	tests := []struct {
		name string
		keys string
		want string
	}{
		{"malformed", previousKeyHex + ",abc", "key 2 of 2"},
		{"current key", olderKeyHex + "," + masterKeyHex, "key 2 is the current " + EnvMasterKey},
		{"repeated", previousKeyHex + "," + olderKeyHex + "," + previousKeyHex, "keys 1 and 3 are the same"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Load(env(validVars(map[string]string{EnvPreviousMasterKeys: tt.keys})))
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("Load() error = %v, want it to contain %q", err, tt.want)
			}
		})
	}
}

func TestLoadReportsEveryProblemAtOnce(t *testing.T) {
	_, err := Load(env(map[string]string{EnvHTTPAddr: "nope", EnvLogLevel: "loud", EnvPreviousMasterKeys: "short"}))
	if err == nil {
		t.Fatal("Load() succeeded, want an error")
	}
	for _, name := range []string{EnvDatabaseURL, EnvHTTPAddr, EnvLogLevel, EnvMasterKey, EnvPreviousMasterKeys} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("Load() error = %q, want it to name %s", err, name)
		}
	}
}

func TestLoadErrorNeverEchoesTheDatabaseURL(t *testing.T) {
	const password = "hunter2-very-secret"
	_, err := Load(env(validVars(map[string]string{EnvDatabaseURL: "postgres://escale:" + password + "@db:bad port/escale"})))
	if err == nil {
		t.Fatal("Load() succeeded, want an error")
	}
	if strings.Contains(err.Error(), password) {
		t.Fatalf("Load() error leaks the password: %q", err)
	}
}

// US-02: a key that is almost valid must not appear, even in part, in the error.
func TestLoadErrorNeverEchoesAMasterKey(t *testing.T) {
	almost := previousKeyHex[:63] + "g"
	_, err := Load(env(validVars(map[string]string{
		EnvMasterKey:          almost,
		EnvPreviousMasterKeys: previousKeyHex + "," + olderKeyHex[:40],
	})))
	if err == nil {
		t.Fatal("Load() succeeded, want an error")
	}
	for _, fragment := range []string{almost[:16], olderKeyHex[:16], "'g'", "U+0067"} {
		if strings.Contains(err.Error(), fragment) {
			t.Errorf("Load() error leaks %q: %q", fragment, err)
		}
	}
}

func TestSecretNeverPrintsItsValue(t *testing.T) {
	const value = "postgres://escale:hunter2@db/escale"
	s := NewSecret(value)
	wrapped := struct{ URL Secret }{URL: s}

	var logs bytes.Buffer
	slog.New(slog.NewJSONHandler(&logs, nil)).Info("config", "url", s, "wrapped", wrapped)
	encoded, err := json.Marshal(wrapped)
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}

	outputs := map[string]string{
		"%s":   fmt.Sprintf("url=%s", s),
		"%v":   fmt.Sprintf("%v", s),
		"%+v":  fmt.Sprintf("%+v", wrapped),
		"%#v":  fmt.Sprintf("%#v", s),
		"%q":   fmt.Sprintf("%q", s),
		"slog": logs.String(),
		"json": string(encoded),
	}
	for name, out := range outputs {
		if strings.Contains(out, "hunter2") {
			t.Errorf("%s output leaks the secret: %s", name, out)
		}
		if !strings.Contains(out, redacted) {
			t.Errorf("%s output = %q, want the placeholder %q", name, out, redacted)
		}
	}
	if s.Reveal() != value {
		t.Errorf("Reveal() = %q, want the original value", s.Reveal())
	}
}
