package rest

import (
	"bytes"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/logging"
)

// observation is one call to RequestObserver.ObserveRequest.
type observation struct {
	method   string
	route    string
	status   int
	duration time.Duration
}

// fakeObserver keeps every request it observes.
type fakeObserver struct {
	mu           sync.Mutex
	observations []observation
}

// ObserveRequest keeps the observation.
func (f *fakeObserver) ObserveRequest(method, route string, status int, duration time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.observations = append(f.observations, observation{method, route, status, duration})
}

// last returns the latest observation, failing t when there is none.
func (f *fakeObserver) last(t *testing.T) observation {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.observations) == 0 {
		t.Fatal("no request was observed")
	}
	return f.observations[len(f.observations)-1]
}

// newMeasuredRouter returns a router whose requests are reported to a fake
// observer, on a fake database that fails with databaseErr.
func newMeasuredRouter(t *testing.T, databaseErr error) (*Router, *fakeObserver) {
	t.Helper()
	observer := &fakeObserver{}
	router, err := NewRouter(Dependencies{
		Logger:         logging.New(&bytes.Buffer{}, slog.LevelDebug),
		Database:       fakeDatabase{err: databaseErr},
		RequestMetrics: observer,
		StaffSessions:  &fakeIdentity{},
		StaffAccounts:  &fakeIdentity{},
	})
	if err != nil {
		t.Fatalf("NewRouter() error = %v", err)
	}
	return router, observer
}

// US-04: every request is measured by route, method and status.
func TestRouterReportsEachRequestToTheMetrics(t *testing.T) {
	tests := []struct {
		name        string
		databaseErr error
		method      string
		target      string
		want        observation
	}{
		{"liveness", nil, http.MethodGet, "/healthz", observation{"GET", "GET /healthz", 200, 0}},
		{"readiness with the database down", errDatabaseDown, http.MethodGet, "/readyz", observation{"GET", "GET /readyz", 503, 0}},
		{"head on a GET route", nil, http.MethodHead, "/healthz", observation{"HEAD", "GET /healthz", 200, 0}},
		{"unknown path", nil, http.MethodGet, "/v1/tickets/tok-ABC123", observation{"GET", "unmatched", 404, 0}},
		{"wrong method", nil, http.MethodDelete, "/healthz", observation{"DELETE", "unmatched", 405, 0}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			router, observer := newMeasuredRouter(t, tt.databaseErr)

			serve(router, tt.method, tt.target, nil)

			got := observer.last(t)
			if got.method != tt.want.method || got.route != tt.want.route || got.status != tt.want.status {
				t.Errorf("observed %s %q %d, want %s %q %d", got.method, got.route, got.status, tt.want.method, tt.want.route, tt.want.status)
			}
			if got.duration <= 0 {
				t.Errorf("observed duration %v, want a positive duration", got.duration)
			}
		})
	}
}

// US-04: a client cannot create metric series at will: unusual methods are
// grouped, and paths never become label values.
func TestMetricsLabelsComeFromAFixedList(t *testing.T) {
	router, observer := newMeasuredRouter(t, nil)

	for _, method := range []string{"PROPFIND", "TRACE", "CONNECT", strings.Repeat("X", 200)} {
		serve(router, method, "/healthz", nil)
		if got := observer.last(t); got.method != otherMethod {
			t.Errorf("method %.20s… observed as %q, want %q", method, got.method, otherMethod)
		}
	}
	for _, target := range []string{"/v1/tickets/tok-SECRET", "/healthz/../etc/passwd", "/" + strings.Repeat("a", 500)} {
		serve(router, http.MethodGet, target, nil)
		if got := observer.last(t); got.route != unmatchedRoute && got.route != "GET /healthz" {
			t.Errorf("target %.30s… observed with route %q, want a registered pattern or %q", target, got.route, unmatchedRoute)
		}
	}
}

func TestMeasureRequestsReportsAPanicAsAServerError(t *testing.T) {
	observer := &fakeObserver{}
	panicking := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") })
	handler := chain(panicking, measureRequests(observer), recoverPanics(logging.New(&bytes.Buffer{}, slog.LevelDebug)))

	serve(handler, http.MethodGet, "/anything", nil)

	if got := observer.last(t); got.status != http.StatusInternalServerError {
		t.Errorf("observed status %d, want 500", got.status)
	}
}

func TestRouterWithoutMetricsMeasuresNothing(t *testing.T) {
	router, _ := newTestRouter(t, nil)

	if rec := serve(router, http.MethodGet, "/healthz", nil); rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
}
