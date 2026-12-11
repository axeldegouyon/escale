// Package config loads the configuration of an Escale instance from
// environment variables and validates all of it at boot, so a misconfigured
// instance stops with a clear message before it serves any traffic.
//
// Secrets are held in Secret values, which never print or log their content.
package config

import (
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// Names of the environment variables read by Load.
const (
	EnvDatabaseURL        = "ESCALE_DATABASE_URL"
	EnvHTTPAddr           = "ESCALE_HTTP_ADDR"
	EnvMetricsAddr        = "ESCALE_METRICS_ADDR"
	EnvLogLevel           = "ESCALE_LOG_LEVEL"
	EnvMasterKey          = "ESCALE_MASTER_KEY"
	EnvPreviousMasterKeys = "ESCALE_PREVIOUS_MASTER_KEYS"
)

// masterKeySize is the length of a master key in bytes (AES-256).
const masterKeySize = 32

// Defaults applied when an optional variable is unset or empty.
const (
	DefaultHTTPAddr = ":8080"
	DefaultLogLevel = slog.LevelInfo
)

// databaseURLFormat describes the expected form of EnvDatabaseURL in errors.
const databaseURLFormat = "such as postgres://USER:PASSWORD@HOST:5432/DATABASE" //nolint:gosec // G101: a format example with placeholders, not a credential

// masterKeyFormat describes the expected form of a master key in errors.
const masterKeyFormat = "64 hexadecimal characters (32 bytes), such as the output of openssl rand -hex 32"

// logLevels is the allow-list of values accepted for EnvLogLevel.
var logLevels = map[string]slog.Level{
	"debug": slog.LevelDebug,
	"info":  slog.LevelInfo,
	"warn":  slog.LevelWarn,
	"error": slog.LevelError,
}

// Config is the validated configuration of one Escale instance.
type Config struct {
	// DatabaseURL is the PostgreSQL connection URL; it contains the password.
	DatabaseURL Secret
	// HTTPAddr is the address the HTTP server listens on, such as ":8080".
	HTTPAddr string
	// MetricsAddr is the address of the Prometheus metrics listener, such as
	// "127.0.0.1:9090", or empty when the metrics are off, the default.
	MetricsAddr string
	// LogLevel is the minimum level written to the logs.
	LogLevel slog.Level
	// MasterKey encrypts the secrets Escale stores, such as LLM provider keys.
	// It holds the 32 raw bytes of the key.
	MasterKey Secret
	// PreviousMasterKeys are the keys MasterKey replaced in a rotation, in raw
	// bytes. They only decrypt the secrets sealed before the rotation, until
	// Escale re-encrypts them at startup; nothing is encrypted with them.
	PreviousMasterKeys []Secret
}

// VariableError reports one missing or invalid environment variable.
// Its message names the variable and never contains the value, which may be secret.
type VariableError struct {
	// Name is the environment variable, such as ESCALE_DATABASE_URL.
	Name string
	// Reason says what is wrong and what is expected.
	Reason string
}

// Error returns the variable name followed by the reason.
func (e *VariableError) Error() string {
	return e.Name + ": " + e.Reason
}

// Load reads the configuration through getenv, applies the defaults and
// validates every variable before returning, so that all problems are
// reported at once.
//
// getenv looks up one environment variable, usually os.Getenv. Load returns
// the validated configuration, or an error that wraps one *VariableError per
// missing or invalid variable.
func Load(getenv func(string) string) (Config, error) {
	cfg := Config{HTTPAddr: DefaultHTTPAddr, LogLevel: DefaultLogLevel}
	var problems []error

	if raw := strings.TrimSpace(getenv(EnvDatabaseURL)); raw == "" {
		problems = append(problems, &VariableError{Name: EnvDatabaseURL, Reason: "is required: set it to the PostgreSQL connection URL, " + databaseURLFormat})
	} else if !isPostgresURL(raw) {
		problems = append(problems, &VariableError{Name: EnvDatabaseURL, Reason: "must be a PostgreSQL connection URL, " + databaseURLFormat})
	} else {
		cfg.DatabaseURL = NewSecret(raw)
	}

	if raw := strings.TrimSpace(getenv(EnvHTTPAddr)); raw != "" {
		if err := validateListenAddr(raw); err != nil {
			problems = append(problems, &VariableError{Name: EnvHTTPAddr, Reason: err.Error()})
		} else {
			cfg.HTTPAddr = raw
		}
	}

	if raw := strings.TrimSpace(getenv(EnvMetricsAddr)); raw != "" {
		if err := validateListenAddr(raw); err != nil {
			problems = append(problems, &VariableError{Name: EnvMetricsAddr, Reason: err.Error()})
		} else if samePort(raw, cfg.HTTPAddr) {
			problems = append(problems, &VariableError{Name: EnvMetricsAddr, Reason: "must use another port than " + EnvHTTPAddr + ": the metrics never share the public port"})
		} else {
			cfg.MetricsAddr = raw
		}
	}

	if raw := strings.TrimSpace(getenv(EnvLogLevel)); raw != "" {
		level, ok := logLevels[strings.ToLower(raw)]
		if !ok {
			problems = append(problems, &VariableError{Name: EnvLogLevel, Reason: "must be one of debug, info, warn, error"})
		} else {
			cfg.LogLevel = level
		}
	}

	if raw := strings.TrimSpace(getenv(EnvMasterKey)); raw == "" {
		problems = append(problems, &VariableError{Name: EnvMasterKey, Reason: "is required: set it to " + masterKeyFormat})
	} else if key, ok := parseMasterKey(raw); !ok {
		problems = append(problems, &VariableError{Name: EnvMasterKey, Reason: "must be " + masterKeyFormat})
	} else {
		cfg.MasterKey = key
	}

	if raw := strings.TrimSpace(getenv(EnvPreviousMasterKeys)); raw != "" {
		keys, err := parsePreviousMasterKeys(raw, cfg.MasterKey)
		if err != nil {
			problems = append(problems, &VariableError{Name: EnvPreviousMasterKeys, Reason: err.Error()})
		} else {
			cfg.PreviousMasterKeys = keys
		}
	}

	if len(problems) > 0 {
		return Config{}, fmt.Errorf("invalid configuration: %w", errors.Join(problems...))
	}
	return cfg, nil
}

// isPostgresURL reports whether raw parses as a URL with the postgres or
// postgresql scheme. The parse error is dropped on purpose: it would quote
// the URL, password included.
func isPostgresURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return u.Scheme == "postgres" || u.Scheme == "postgresql"
}

// validateListenAddr checks that addr is a host:port pair with a port
// between 0 and 65535; the host may be empty to listen on every interface.
// It returns an error describing the expected format when it is not.
func validateListenAddr(addr string) error {
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return errors.New("must be host:port, such as :8080 or 127.0.0.1:8080")
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 0 || n > 65535 {
		return errors.New("must end with a port number between 0 and 65535")
	}
	return nil
}

// samePort reports whether two valid listen addresses use the same fixed
// port. Port 0, which picks a free port, never clashes.
//
// a and b are host:port addresses. It returns true when both name the same
// port other than 0.
func samePort(a, b string) bool {
	_, portA, errA := net.SplitHostPort(a)
	_, portB, errB := net.SplitHostPort(b)
	if errA != nil || errB != nil {
		return false
	}
	numberA, errA := strconv.Atoi(portA)
	numberB, errB := strconv.Atoi(portB)
	return errA == nil && errB == nil && numberA != 0 && numberA == numberB
}

// parseMasterKey decodes a master key written as hexadecimal characters.
// The decoding error is dropped on purpose: it would quote a character of
// the key.
//
// raw is the hexadecimal text. It returns the raw key bytes in a Secret, and
// false when raw is not exactly masterKeySize bytes in hexadecimal.
func parseMasterKey(raw string) (Secret, bool) {
	if len(raw) != hex.EncodedLen(masterKeySize) {
		return Secret{}, false
	}
	key, err := hex.DecodeString(raw)
	if err != nil {
		return Secret{}, false
	}
	return NewSecret(string(key)), true
}

// parsePreviousMasterKeys decodes a comma-separated list of master keys,
// each written as hexadecimal characters.
//
// raw is the list. current is the decoded current master key, or a zero
// Secret when it is missing or invalid. It returns the raw keys in list
// order, or an error that names the faulty key by its position when a key is
// malformed, repeats another one of the list, or is the current key.
func parsePreviousMasterKeys(raw string, current Secret) ([]Secret, error) {
	items := strings.Split(raw, ",")
	keys := make([]Secret, 0, len(items))
	positions := make(map[string]int, len(items))
	for i, item := range items {
		position := i + 1
		key, ok := parseMasterKey(strings.TrimSpace(item))
		if !ok {
			return nil, fmt.Errorf("key %d of %d must be %s; separate the keys with commas", position, len(items), masterKeyFormat)
		}
		if !current.IsZero() && key.Reveal() == current.Reveal() {
			return nil, fmt.Errorf("key %d is the current %s: list only the keys it replaced", position, EnvMasterKey)
		}
		if first, repeated := positions[key.Reveal()]; repeated {
			return nil, fmt.Errorf("keys %d and %d are the same", first, position)
		}
		positions[key.Reveal()] = position
		keys = append(keys, key)
	}
	return keys, nil
}
