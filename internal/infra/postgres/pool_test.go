package postgres

import (
	"context"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"
)

func TestConnectRefusesAnInvalidURLWithoutQuotingIt(t *testing.T) {
	const password = "hunter2-secret"
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	_, err := Connect(context.Background(), "postgres://escale:"+password+"@db:notaport/escale", logger)

	if err == nil {
		t.Fatal("Connect() accepted an invalid URL")
	}
	if strings.Contains(err.Error(), password) {
		t.Errorf("Connect() error leaks the password: %v", err)
	}
}

func TestConnectGivesUpWhenTheDatabaseNeverAnswers(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()

	// Nothing listens on port 1, so every attempt is refused.
	_, err := Connect(ctx, "postgres://escale:pw@127.0.0.1:1/escale?connect_timeout=1", logger)

	if err == nil || !strings.Contains(err.Error(), "not reachable") {
		t.Fatalf("Connect() error = %v, want a not-reachable error once the context ends", err)
	}
}
