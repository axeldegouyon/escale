package rest

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/logging"
)

// BenchmarkProbe measures one request through the whole middleware chain,
// metrics included. Run with go test -bench Probe.
func BenchmarkProbe(b *testing.B) {
	router, err := NewRouter(Dependencies{
		Logger:         logging.New(&bytes.Buffer{}, slog.LevelWarn),
		Database:       fakeDatabase{},
		RequestMetrics: discardObserver{},
		StaffSessions:  &fakeIdentity{},
		StaffAccounts:  &fakeIdentity{},
	})
	if err != nil {
		b.Fatal(err)
	}
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/healthz", nil)
	for b.Loop() {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("status = %d", rec.Code)
		}
	}
}

// discardObserver is a RequestObserver that keeps nothing.
type discardObserver struct{}

// ObserveRequest drops the observation.
func (discardObserver) ObserveRequest(string, string, int, time.Duration) {}
