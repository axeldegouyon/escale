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

const validDatabaseURL = "postgres://escale:s3cret-pw@db:5432/escale?sslmode=disable"

// env returns a getenv function backed by vars.
func env(vars map[string]string) func(string) string {
	return func(name string) string { return vars[name] }
}

func TestLoadAppliesDefaults(t *testing.T) {
	cfg, err := Load(env(map[string]string{EnvDatabaseURL: validDatabaseURL}))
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
}

func TestLoadReadsOptionalVariables(t *testing.T) {
	cfg, err := Load(env(map[string]string{
		EnvDatabaseURL: validDatabaseURL,
		EnvHTTPAddr:    "127.0.0.1:9000",
		EnvLogLevel:    "DEBUG",
	}))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.HTTPAddr != "127.0.0.1:9000" {
		t.Errorf("HTTPAddr = %q, want 127.0.0.1:9000", cfg.HTTPAddr)
	}
	if cfg.LogLevel != slog.LevelDebug {
		t.Errorf("LogLevel = %v, want DEBUG", cfg.LogLevel)
	}
}

func TestLoadNamesMissingDatabaseURL(t *testing.T) {
	_, err := Load(env(nil))
	if err == nil {
		t.Fatal("Load() succeeded without a database URL")
	}
	var varErr *VariableError
	if !errors.As(err, &varErr) || varErr.Name != EnvDatabaseURL {
		t.Fatalf("Load() error = %v, want a *VariableError naming %s", err, EnvDatabaseURL)
	}
}

func TestLoadRejectsInvalidValues(t *testing.T) {
	tests := []struct {
		name     string
		vars     map[string]string
		variable string
	}{
		{"database URL with another scheme", map[string]string{EnvDatabaseURL: "mysql://u:p@db/escale"}, EnvDatabaseURL},
		{"database URL that is not a URL", map[string]string{EnvDatabaseURL: "postgres://u:p@db:port with space/x"}, EnvDatabaseURL},
		{"listen address without port", map[string]string{EnvDatabaseURL: validDatabaseURL, EnvHTTPAddr: "localhost"}, EnvHTTPAddr},
		{"listen address with port out of range", map[string]string{EnvDatabaseURL: validDatabaseURL, EnvHTTPAddr: ":70000"}, EnvHTTPAddr},
		{"unknown log level", map[string]string{EnvDatabaseURL: validDatabaseURL, EnvLogLevel: "verbose"}, EnvLogLevel},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Load(env(tt.vars))
			if err == nil {
				t.Fatal("Load() succeeded, want an error")
			}
			if !strings.Contains(err.Error(), tt.variable) {
				t.Errorf("Load() error = %q, want it to name %s", err, tt.variable)
			}
		})
	}
}

func TestLoadReportsEveryProblemAtOnce(t *testing.T) {
	_, err := Load(env(map[string]string{EnvHTTPAddr: "nope", EnvLogLevel: "loud"}))
	if err == nil {
		t.Fatal("Load() succeeded, want an error")
	}
	for _, name := range []string{EnvDatabaseURL, EnvHTTPAddr, EnvLogLevel} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("Load() error = %q, want it to name %s", err, name)
		}
	}
}

func TestLoadErrorNeverEchoesTheDatabaseURL(t *testing.T) {
	const password = "hunter2-very-secret"
	_, err := Load(env(map[string]string{EnvDatabaseURL: "postgres://escale:" + password + "@db:bad port/escale"}))
	if err == nil {
		t.Fatal("Load() succeeded, want an error")
	}
	if strings.Contains(err.Error(), password) {
		t.Fatalf("Load() error leaks the password: %q", err)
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
