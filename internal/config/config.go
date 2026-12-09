// Package config loads the configuration of an Escale instance from
// environment variables and validates all of it at boot, so a misconfigured
// instance stops with a clear message before it serves any traffic.
//
// Secrets are held in Secret values, which never print or log their content.
package config

import (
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
	EnvDatabaseURL = "ESCALE_DATABASE_URL"
	EnvHTTPAddr    = "ESCALE_HTTP_ADDR"
	EnvLogLevel    = "ESCALE_LOG_LEVEL"
)

// Defaults applied when an optional variable is unset or empty.
const (
	DefaultHTTPAddr = ":8080"
	DefaultLogLevel = slog.LevelInfo
)

// databaseURLFormat describes the expected form of EnvDatabaseURL in errors.
const databaseURLFormat = "such as postgres://USER:PASSWORD@HOST:5432/DATABASE" //nolint:gosec // G101: a format example with placeholders, not a credential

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
	// LogLevel is the minimum level written to the logs.
	LogLevel slog.Level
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

	if raw := strings.TrimSpace(getenv(EnvLogLevel)); raw != "" {
		level, ok := logLevels[strings.ToLower(raw)]
		if !ok {
			problems = append(problems, &VariableError{Name: EnvLogLevel, Reason: "must be one of debug, info, warn, error"})
		} else {
			cfg.LogLevel = level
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
