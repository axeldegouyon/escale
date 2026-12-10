package rest

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestHealthAnswersOK(t *testing.T) {
	router, _ := newTestRouter(t, nil)

	rec := serve(router, http.MethodGet, "/healthz", nil)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body ProbeStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Status != ProbeStatusStatusOk {
		t.Fatalf("body = %s, want {\"status\":\"ok\"}", rec.Body)
	}
}

func TestReadinessAnswersOKWhenTheDatabaseAnswers(t *testing.T) {
	router, _ := newTestRouter(t, nil)

	rec := serve(router, http.MethodGet, "/readyz", nil)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %s)", rec.Code, rec.Body)
	}
}

// US-04: with the database down, /readyz returns 503 while /healthz still returns 200.
func TestReadinessFailsButHealthHoldsWhenTheDatabaseIsDown(t *testing.T) {
	router, logs := newTestRouter(t, errDatabaseDown)

	ready := serve(router, http.MethodGet, "/readyz", nil)
	health := serve(router, http.MethodGet, "/healthz", nil)

	p := decodeProblem(t, ready, http.StatusServiceUnavailable)
	if p.Detail == nil || strings.Contains(*p.Detail, "10.0.0.5") {
		t.Errorf("detail = %v, want a generic message without the database error", p.Detail)
	}
	if health.Code != http.StatusOK {
		t.Errorf("/healthz status = %d, want 200 while the database is down", health.Code)
	}
	warning := findRecord(t, logs, "not ready: the database does not answer")
	if warning["error"] != errDatabaseDown.Error() {
		t.Errorf("warning error = %v, want the database error for the operator", warning["error"])
	}
}
