package rest

import (
	"net/http"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func TestUnknownPathAnswersNotFoundProblem(t *testing.T) {
	router, logs := newTestRouter(t, nil)

	rec := serve(router, http.MethodGet, "/v1/nothing-here?token=abc", nil)

	p := decodeProblem(t, rec, http.StatusNotFound)
	if p.Detail == nil || *p.Detail != detailNoRoute {
		t.Errorf("detail = %v, want %q", p.Detail, detailNoRoute)
	}
	if strings.Contains(logs.String(), "token=abc") || strings.Contains(logs.String(), "nothing-here") {
		t.Errorf("access log leaks the path or query string:\n%s", logs)
	}
	if got := findRecord(t, logs, "request")["route"]; got != "unmatched" {
		t.Errorf("route = %v, want unmatched", got)
	}
}

func TestWrongMethodAnswersMethodNotAllowedProblem(t *testing.T) {
	router, _ := newTestRouter(t, nil)

	rec := serve(router, http.MethodPost, "/healthz", nil)

	decodeProblem(t, rec, http.StatusMethodNotAllowed)
	if allow := rec.Header().Get("Allow"); !strings.Contains(allow, http.MethodGet) {
		t.Errorf("Allow = %q, want it to list GET", allow)
	}
}

func TestEveryResponseHasARequestID(t *testing.T) {
	router, logs := newTestRouter(t, nil)

	rec := serve(router, http.MethodGet, "/healthz", nil)

	id := rec.Header().Get(requestIDHeader)
	if !regexp.MustCompile(`^[A-Z2-7]{26,}$`).MatchString(id) {
		t.Fatalf("%s = %q, want a generated random ID", requestIDHeader, id)
	}
	if got := findRecord(t, logs, "request")["request_id"]; got != id {
		t.Errorf("logged request_id = %v, want %q", got, id)
	}
}

func TestIncomingRequestIDIsKeptOnlyWhenSafe(t *testing.T) {
	tests := []struct {
		name     string
		incoming string
		kept     bool
	}{
		{"proxy token", "edge-7f3a.9_B", true},
		{"too long", strings.Repeat("a", maxRequestIDLength+1), false},
		{"log injection attempt", "abc\n{\"level\":\"ERROR\"}", false},
		{"spaces", "abc def", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			router, _ := newTestRouter(t, nil)

			rec := serve(router, http.MethodGet, "/healthz", http.Header{requestIDHeader: {tt.incoming}})

			got := rec.Header().Get(requestIDHeader)
			if kept := got == tt.incoming; kept != tt.kept {
				t.Errorf("%s = %q for incoming %q, kept = %v, want %v", requestIDHeader, got, tt.incoming, kept, tt.kept)
			}
		})
	}
}

// US-04: every request is logged as JSON with a request ID, route, status and duration.
func TestAccessLogDescribesEachRequest(t *testing.T) {
	router, logs := newTestRouter(t, nil)

	serve(router, http.MethodGet, "/healthz", nil)

	record := findRecord(t, logs, "request")
	want := map[string]any{"method": "GET", "route": "GET /healthz", "status": float64(200)}
	for key, value := range want {
		if record[key] != value {
			t.Errorf("log %s = %v, want %v", key, record[key], value)
		}
	}
	for _, key := range []string{"request_id", "duration_ms", "bytes"} {
		if _, ok := record[key]; !ok {
			t.Errorf("log record has no %s: %v", key, record)
		}
	}
}

func TestResponsesCarryTheSecurityHeaders(t *testing.T) {
	router, _ := newTestRouter(t, nil)

	for _, target := range []string{"/healthz", "/missing"} {
		rec := serve(router, http.MethodGet, target, nil)
		want := map[string]string{
			"X-Content-Type-Options":  "nosniff",
			"X-Frame-Options":         "DENY",
			"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
			"Referrer-Policy":         "no-referrer",
			"Cache-Control":           "no-store",
		}
		for name, value := range want {
			if got := rec.Header().Get(name); got != value {
				t.Errorf("%s: %s = %q, want %q", target, name, got, value)
			}
		}
	}
}

func TestRoutesAreSortedAndComplete(t *testing.T) {
	router, _ := newTestRouter(t, nil)

	want := contractRoutes(t)
	got := router.Routes()
	if !slices.IsSorted(got) || strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("Routes() = %v, want %v", got, want)
	}
}
