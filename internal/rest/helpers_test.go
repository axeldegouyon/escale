package rest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/axeldegouyon/escale/internal/logging"
)

// fakeDatabase is a Pinger whose answer the test chooses.
type fakeDatabase struct {
	err error
}

// Ping returns the configured error.
func (f fakeDatabase) Ping(context.Context) error {
	return f.err
}

// errDatabaseDown is the error of an unreachable fake database.
var errDatabaseDown = errors.New("dial tcp 10.0.0.5:5432: connection refused")

// newTestRouter returns a router on a fake database and the buffer that
// receives its JSON logs.
func newTestRouter(t *testing.T, databaseErr error) (*Router, *bytes.Buffer) {
	t.Helper()
	var logs bytes.Buffer
	router, err := NewRouter(Dependencies{
		Logger:        logging.New(&logs, slog.LevelDebug),
		Database:      fakeDatabase{err: databaseErr},
		StaffSessions: &fakeIdentity{},
		StaffAccounts: &fakeIdentity{},
	})
	if err != nil {
		t.Fatalf("NewRouter() error = %v", err)
	}
	return router, &logs
}

// serve sends one request through handler and returns the recorded response.
func serve(handler http.Handler, method, target string, header http.Header) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(context.Background(), method, target, nil)
	for name, values := range header {
		for _, value := range values {
			req.Header.Add(name, value)
		}
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

// decodeProblem checks that rec holds a problem document with the given
// status and returns it.
func decodeProblem(t *testing.T, rec *httptest.ResponseRecorder, status int) Problem {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status = %d, want %d (body %s)", rec.Code, status, rec.Body)
	}
	if got := rec.Header().Get("Content-Type"); got != problemContentType {
		t.Fatalf("Content-Type = %q, want %q", got, problemContentType)
	}
	var p Problem
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatalf("body is not a problem document: %v (%s)", err, rec.Body)
	}
	if p.Status != status || p.Type != problemTypeBlank || p.Title != http.StatusText(status) {
		t.Fatalf("problem = %+v, want status %d, type %q and title %q", p, status, problemTypeBlank, http.StatusText(status))
	}
	return p
}

// logRecords parses the JSON log lines in logs.
func logRecords(t *testing.T, logs *bytes.Buffer) []map[string]any {
	t.Helper()
	var records []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(logs.String()), "\n") {
		if line == "" {
			continue
		}
		var record map[string]any
		if err := json.Unmarshal([]byte(line), &record); err != nil {
			t.Fatalf("log line is not JSON: %q", line)
		}
		records = append(records, record)
	}
	return records
}

// findRecord returns the first log record whose message is msg, failing the
// test when there is none.
func findRecord(t *testing.T, logs *bytes.Buffer, msg string) map[string]any {
	t.Helper()
	for _, record := range logRecords(t, logs) {
		if record["msg"] == msg {
			return record
		}
	}
	t.Fatalf("no log record with message %q in:\n%s", msg, logs)
	return nil
}
