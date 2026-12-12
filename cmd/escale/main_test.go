package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/axeldegouyon/escale/internal/config"
)

// US-01: started without a database URL, the binary exits with a clear message.
func TestRunRefusesToStartWithoutADatabaseURL(t *testing.T) {
	var logs bytes.Buffer

	err := run(context.Background(), func(string) string { return "" }, &logs)

	if err == nil {
		t.Fatal("run() started without a database URL")
	}
	if !strings.Contains(err.Error(), config.EnvDatabaseURL) {
		t.Errorf("run() error = %q, want it to name %s", err, config.EnvDatabaseURL)
	}
}

// US-02: started without a master key, the binary names the variable before
// it touches the database.
func TestRunRefusesToStartWithoutAMasterKey(t *testing.T) {
	var logs bytes.Buffer
	env := map[string]string{config.EnvDatabaseURL: "postgres://escale:pw@db.invalid:5432/escale"}

	err := run(context.Background(), func(name string) string { return env[name] }, &logs)

	if err == nil {
		t.Fatal("run() started without a master key")
	}
	if !strings.Contains(err.Error(), config.EnvMasterKey) {
		t.Errorf("run() error = %q, want it to name %s", err, config.EnvMasterKey)
	}
	if logs.Len() != 0 {
		t.Errorf("run() logged before the configuration was valid: %s", logs.String())
	}
}

// US-01: the process itself exits with a non-zero code and the message on stderr.
func TestBinaryExitsWithNonZeroCodeWithoutADatabaseURL(t *testing.T) {
	if os.Getenv("ESCALE_TEST_RUN_MAIN") == "1" {
		// The binary runs without arguments, as the container does.
		os.Args = os.Args[:1]
		main()
		return
	}
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestBinaryExitsWithNonZeroCodeWithoutADatabaseURL$")
	cmd.Env = []string{"ESCALE_TEST_RUN_MAIN=1"}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr

	err := cmd.Run()

	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() == 0 {
		t.Fatalf("process error = %v, want a non-zero exit code", err)
	}
	if !strings.Contains(stderr.String(), config.EnvDatabaseURL) {
		t.Errorf("stderr = %q, want it to name %s", stderr.String(), config.EnvDatabaseURL)
	}
}
