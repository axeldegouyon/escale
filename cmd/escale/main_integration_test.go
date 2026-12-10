//go:build integration

package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/config"
	"github.com/axeldegouyon/escale/internal/infra/aesgcm"
	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

// Master keys of the tests, in hexadecimal as an operator writes them.
const (
	firstKeyHex  = "1111111111111111111111111111111111111111111111111111111111111111"
	secondKeyHex = "2222222222222222222222222222222222222222222222222222222222222222"
	lostKeyHex   = "3333333333333333333333333333333333333333333333333333333333333333"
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
		config.EnvMasterKey:   firstKeyHex,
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

// startAndStop runs Escale with env until it listens, then stops it.
//
// It returns the logs, and fails t when Escale does not start within 30s or
// does not stop cleanly.
func startAndStop(t *testing.T, env map[string]string) string {
	t.Helper()
	var logs syncBuffer
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- run(ctx, func(name string) string { return env[name] }, &logs) }()

	deadline := time.Now().Add(30 * time.Second)
	for !strings.Contains(logs.String(), `"msg":"listening"`) {
		select {
		case err := <-done:
			t.Fatalf("run() returned before listening: %v; logs:\n%s", err, logs.String())
		default:
		}
		if time.Now().After(deadline) {
			t.Fatalf("the server did not start within 30s; logs:\n%s", logs.String())
		}
		time.Sleep(50 * time.Millisecond)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("run() after cancel = %v, want nil", err)
	}
	return logs.String()
}

// mustKey decodes a hexadecimal test key.
func mustKey(t *testing.T, hexKey string) []byte {
	t.Helper()
	key, err := hex.DecodeString(hexKey)
	if err != nil {
		t.Fatalf("decode test key: %v", err)
	}
	return key
}

// storedSecret returns the raw bytes of the secret in test_providers, read
// directly from the database.
func storedSecret(t *testing.T, pool *pgxpool.Pool) []byte {
	t.Helper()
	var sealed []byte
	if err := pool.QueryRow(context.Background(), "SELECT api_key_encrypted FROM test_providers WHERE id = 1").Scan(&sealed); err != nil {
		t.Fatalf("read the stored secret: %v", err)
	}
	return sealed
}

// US-02: a master key rotation, from the operator's point of view, through
// the real startup: the secret sealed with the first key moves to the second
// key, the first key can then be removed, and a missing key stops the start
// with a message that says what to do. The database only ever holds
// ciphertext.
func TestRunRotatesTheMasterKey(t *testing.T) {
	const apiKey = "sk-live-0123456789abcdef"
	url := pgtest.NewDatabase(t)
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer pool.Close()

	firstBox, err := aesgcm.NewSecretBox(mustKey(t, firstKeyHex))
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := firstBox.Seal([]byte(apiKey))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), "CREATE TABLE test_providers (id int PRIMARY KEY, api_key_encrypted bytea)"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), "INSERT INTO test_providers VALUES (1, $1)", []byte(sealed)); err != nil {
		t.Fatal(err)
	}
	if raw := storedSecret(t, pool); bytes.Contains(raw, []byte(apiKey)) {
		t.Fatalf("the database holds the plaintext: %x", raw)
	}

	// Step 1: the new key becomes current, the old one is listed as previous.
	env := map[string]string{
		config.EnvDatabaseURL:        url,
		config.EnvHTTPAddr:           freeAddr(t),
		config.EnvMasterKey:          secondKeyHex,
		config.EnvPreviousMasterKeys: firstKeyHex,
	}
	logs := startAndStop(t, env)
	for _, want := range []string{`"msg":"stored secrets re-encrypted with the current master key","count":1`, `"variable":"ESCALE_PREVIOUS_MASTER_KEYS"`} {
		if !strings.Contains(logs, want) {
			t.Errorf("logs lack %s:\n%s", want, logs)
		}
	}
	secondBox, err := aesgcm.NewSecretBox(mustKey(t, secondKeyHex))
	if err != nil {
		t.Fatal(err)
	}
	raw := storedSecret(t, pool)
	if bytes.Contains(raw, []byte(apiKey)) {
		t.Fatalf("the database holds the plaintext: %x", raw)
	}
	if !bytes.HasPrefix(raw, secondBox.CurrentPrefix()) {
		t.Fatalf("the stored secret does not use the new key: %x", raw)
	}
	if opened, err := secondBox.Open(raw); err != nil || string(opened) != apiKey {
		t.Fatalf("the new key alone opens the stored secret as %q, %v", opened, err)
	}

	// Step 2: the old key is removed from the configuration.
	delete(env, config.EnvPreviousMasterKeys)
	env[config.EnvHTTPAddr] = freeAddr(t)
	if logs := startAndStop(t, env); strings.Contains(logs, "re-encrypted") {
		t.Errorf("a start with nothing to move re-encrypted secrets:\n%s", logs)
	}

	// A start with the wrong key refuses to serve and says what to do.
	env[config.EnvMasterKey] = lostKeyHex
	env[config.EnvHTTPAddr] = freeAddr(t)
	var failedLogs syncBuffer
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	err = run(ctx, func(name string) string { return env[name] }, &failedLogs)
	if !errors.Is(err, aesgcm.ErrUnknownKey) || !strings.Contains(err.Error(), config.EnvPreviousMasterKeys) {
		t.Fatalf("run() with a key that did not seal the stored secret = %v, want ErrUnknownKey naming %s", err, config.EnvPreviousMasterKeys)
	}
	if strings.Contains(failedLogs.String(), `"msg":"listening"`) {
		t.Error("Escale served traffic with a stored secret it cannot open")
	}
	for _, output := range []string{err.Error(), failedLogs.String(), logs} {
		for _, key := range []string{firstKeyHex, secondKeyHex, lostKeyHex, apiKey} {
			if strings.Contains(output, key[:16]) {
				t.Errorf("output leaks key material %s…: %s", key[:16], output)
			}
		}
	}
}
