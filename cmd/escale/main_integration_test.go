//go:build integration

package main

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/config"
	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

// TestMain shares one PostgreSQL container between the tests of the package.
func TestMain(m *testing.M) {
	pgtest.Main(m)
}

// syncBuffer is a bytes.Buffer safe for the concurrent writes of the logger
// and the reads of the test.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

// Write appends p under the lock.
func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

// String returns the content under the lock.
func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// freeAddr returns a local address with a port nothing listens on.
func freeAddr(t *testing.T) string {
	t.Helper()
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("find a free port: %v", err)
	}
	addr := listener.Addr().String()
	_ = listener.Close()
	return addr
}

// get fetches url and returns the status code, failing t on a transport error.
func get(t *testing.T, url string) int {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, url, nil)
	if err != nil {
		t.Fatalf("build GET %s: %v", url, err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET %s: %v", url, err)
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode
}

// The whole skeleton: configuration, database wait, migrations, HTTP serving
// and graceful stop.
func TestRunServesProbesAndStopsGracefully(t *testing.T) {
	addr := freeAddr(t)
	env := map[string]string{
		config.EnvDatabaseURL: pgtest.NewDatabase(t),
		config.EnvHTTPAddr:    addr,
	}
	var logs syncBuffer
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- run(ctx, func(name string) string { return env[name] }, &logs) }()

	deadline := time.Now().Add(30 * time.Second)
	for !strings.Contains(logs.String(), `"msg":"listening"`) {
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("the server did not start within 30s; logs:\n%s", logs.String())
		}
		time.Sleep(50 * time.Millisecond)
	}

	if status := get(t, "http://"+addr+"/healthz"); status != http.StatusOK {
		t.Errorf("/healthz status = %d, want 200", status)
	}
	if status := get(t, "http://"+addr+"/readyz"); status != http.StatusOK {
		t.Errorf("/readyz status = %d, want 200", status)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run() after cancel = %v, want nil", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("run() did not return within 30s of the cancel")
	}

	for _, want := range []string{`"msg":"migration applied"`, `"msg":"database ready"`, `"msg":"stopped"`} {
		if !strings.Contains(logs.String(), want) {
			t.Errorf("logs lack %s:\n%s", want, logs.String())
		}
	}
	if strings.Contains(logs.String(), "postgres://") {
		t.Errorf("logs leak the database URL:\n%s", logs.String())
	}
}
