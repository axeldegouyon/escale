package prom

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus/testutil"
)

// newLazyPool returns a pool that never connects, since no test acquires a
// connection: its statistics are all zero.
func newLazyPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	config, err := pgxpool.ParseConfig("postgres://escale@127.0.0.1:1/escale?pool_max_conns=7")
	if err != nil {
		t.Fatalf("parse the pool config: %v", err)
	}
	pool, err := pgxpool.NewWithConfig(context.Background(), config)
	if err != nil {
		t.Fatalf("create the pool: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// scrape requests target from the metrics handler and returns the status
// and body.
func scrape(t *testing.T, m *Metrics, method, target string) (int, string) {
	t.Helper()
	req := httptest.NewRequestWithContext(context.Background(), method, target, nil)
	rec := httptest.NewRecorder()
	m.Handler(slog.New(slog.NewTextHandler(io.Discard, nil))).ServeHTTP(rec, req)
	return rec.Code, rec.Body.String()
}

// US-04: the endpoint serves the request metrics, the pool, the runtime and
// the version.
func TestMetricsEndpointServesEveryMetric(t *testing.T) {
	m := NewMetrics("v1.2.3", newLazyPool(t))
	m.ObserveRequest("GET", "GET /healthz", 200, 3*time.Millisecond)
	m.ObserveRequest("GET", "GET /healthz", 200, 7*time.Millisecond)
	m.ObserveRequest("GET", "unmatched", 404, time.Millisecond)

	status, body := scrape(t, m, http.MethodGet, "/metrics")

	if status != http.StatusOK {
		t.Fatalf("GET /metrics status = %d, want 200", status)
	}
	want := []string{
		`escale_http_requests_total{method="GET",route="GET /healthz",status="200"} 2`,
		`escale_http_requests_total{method="GET",route="unmatched",status="404"} 1`,
		`escale_http_request_duration_seconds_count{method="GET",route="GET /healthz"} 2`,
		`escale_http_request_duration_seconds_bucket{method="GET",route="GET /healthz",le="0.005"} 1`,
		`escale_build_info{version="v1.2.3"} 1`,
		`escale_db_pool_connections{state="acquired"} 0`,
		`escale_db_pool_connections{state="idle"} 0`,
		`escale_db_pool_connections{state="opening"} 0`,
		`escale_db_pool_max_connections 7`,
		`escale_db_pool_acquires_total 0`,
		`escale_db_pool_empty_acquires_total 0`,
		`escale_db_pool_acquire_seconds_total 0`,
		`go_goroutines `,
		`go_memstats_heap_alloc_bytes `,
	}
	if runtime.GOOS == "linux" {
		want = append(want, `process_resident_memory_bytes `, `process_open_fds `)
	}
	for _, line := range want {
		if !strings.Contains(body, line) {
			t.Errorf("metrics lack %q", line)
		}
	}
}

func TestMetricsFollowThePrometheusNamingRules(t *testing.T) {
	m := NewMetrics("dev", newLazyPool(t))
	m.ObserveRequest("GET", "GET /healthz", 200, time.Millisecond)

	problems, err := testutil.GatherAndLint(m.registry)
	if err != nil {
		t.Fatalf("GatherAndLint() error = %v", err)
	}
	for _, p := range problems {
		if strings.HasPrefix(p.Metric, namespace+"_") {
			t.Errorf("%s: %s", p.Metric, p.Text)
		}
	}
}

func TestMetricsHandlerServesOnlyGetMetrics(t *testing.T) {
	m := NewMetrics("dev", newLazyPool(t))
	tests := []struct {
		method, target string
		want           int
	}{
		{http.MethodGet, "/", http.StatusNotFound},
		{http.MethodGet, "/healthz", http.StatusNotFound},
		{http.MethodPost, "/metrics", http.StatusMethodNotAllowed},
		{http.MethodHead, "/metrics", http.StatusOK},
	}
	for _, tt := range tests {
		if status, _ := scrape(t, m, tt.method, tt.target); status != tt.want {
			t.Errorf("%s %s status = %d, want %d", tt.method, tt.target, status, tt.want)
		}
	}
}

// Each Metrics has its own registry: two of them never mix their values,
// and nothing is registered globally.
func TestMetricsAreIsolated(t *testing.T) {
	first := NewMetrics("dev", newLazyPool(t))
	second := NewMetrics("dev", newLazyPool(t))

	first.ObserveRequest("GET", "GET /healthz", 200, time.Millisecond)

	if _, body := scrape(t, second, http.MethodGet, "/metrics"); strings.Contains(body, `escale_http_requests_total{`) {
		t.Error("a request observed by one Metrics shows in another")
	}
	if got := testutil.ToFloat64(first.requests.WithLabelValues("GET", "GET /healthz", "200")); got != 1 {
		t.Errorf("requests counter = %v, want 1", got)
	}
}

func TestMetricsAreSafeForConcurrentUse(t *testing.T) {
	m := NewMetrics("dev", newLazyPool(t))
	done := make(chan struct{})
	for range 8 {
		go func() {
			defer func() { done <- struct{}{} }()
			for range 200 {
				m.ObserveRequest("GET", "GET /healthz", 200, time.Millisecond)
			}
		}()
	}
	for range 4 {
		if status, _ := scrape(t, m, http.MethodGet, "/metrics"); status != http.StatusOK {
			t.Errorf("concurrent scrape status = %d, want 200", status)
		}
	}
	for range 8 {
		<-done
	}

	_, body := scrape(t, m, http.MethodGet, "/metrics")
	if !bytes.Contains([]byte(body), []byte(`escale_http_requests_total{method="GET",route="GET /healthz",status="200"} 1600`)) {
		t.Error("the counter lost requests observed concurrently")
	}
}
