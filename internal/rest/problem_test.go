package rest

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/logging"
)

func TestProblemFromErrorMapsEachCategory(t *testing.T) {
	tests := []struct {
		err    error
		status int
	}{
		{fmt.Errorf("ticket 42: %w", domain.ErrNotFound), http.StatusNotFound},
		{fmt.Errorf("reopen: %w", domain.ErrConflict), http.StatusConflict},
		{fmt.Errorf("token expired: %w", domain.ErrUnauthenticated), http.StatusUnauthorized},
		{fmt.Errorf("agent on admin route: %w", domain.ErrForbidden), http.StatusForbidden},
		{fmt.Errorf("llm timeout: %w", domain.ErrUnavailable), http.StatusServiceUnavailable},
		{fmt.Errorf("decode: %w", &http.MaxBytesError{Limit: 1}), http.StatusRequestEntityTooLarge},
		{errors.New("pq: relation \"tickets\" does not exist"), http.StatusInternalServerError},
	}
	for _, tt := range tests {
		t.Run(http.StatusText(tt.status), func(t *testing.T) {
			p := problemFromError(tt.err)

			if p.Status != tt.status || p.Title != http.StatusText(tt.status) || p.Type != problemTypeBlank {
				t.Fatalf("problem = %+v, want status %d", p, tt.status)
			}
			if p.Detail == nil || strings.Contains(*p.Detail, tt.err.Error()) {
				t.Errorf("detail = %v, want a generic message that does not quote %q", p.Detail, tt.err)
			}
		})
	}
}

func TestProblemFromErrorNamesInvalidFields(t *testing.T) {
	err := fmt.Errorf("create ticket: %w", &domain.ValidationError{Fields: []domain.FieldError{
		{Field: "description", Reason: "must be at most 10000 characters"},
	}})

	p := problemFromError(err)

	if p.Status != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422", p.Status)
	}
	if p.Errors == nil || len(*p.Errors) != 1 || (*p.Errors)[0].Field != "description" {
		t.Fatalf("errors = %v, want the description field", p.Errors)
	}
}

func TestWriteProblemChallengesUnauthenticatedClients(t *testing.T) {
	rec := httptest.NewRecorder()

	writeProblem(rec, newProblem(http.StatusUnauthorized, "Authentication is required."))

	decodeProblem(t, rec, http.StatusUnauthorized)
	if got := rec.Header().Get("WWW-Authenticate"); got != "Bearer" {
		t.Errorf("WWW-Authenticate = %q, want Bearer", got)
	}
}

func TestHandlerErrorLogsServerFailuresOnly(t *testing.T) {
	var logs bytes.Buffer
	errs := errorResponder{logger: logging.New(&logs, slog.LevelInfo)}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", nil)

	errs.handlerError(httptest.NewRecorder(), req, fmt.Errorf("ticket: %w", domain.ErrNotFound))
	if logs.Len() != 0 {
		t.Fatalf("a client error was logged at info level: %s", logs.String())
	}

	rec := httptest.NewRecorder()
	errs.handlerError(rec, req, errors.New("connection reset by peer"))
	decodeProblem(t, rec, http.StatusInternalServerError)
	if got := findRecord(t, &logs, "request failed")["error"]; got != "connection reset by peer" {
		t.Errorf("logged error = %v, want the cause for the operator", got)
	}
}

func TestRequestErrorNeverEchoesTheInput(t *testing.T) {
	var logs bytes.Buffer
	errs := errorResponder{logger: logging.New(&logs, slog.LevelDebug)}
	rec := httptest.NewRecorder()

	errs.requestError(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", nil),
		errors.New(`invalid format for parameter id: "<script>alert(1)</script>"`))

	p := decodeProblem(t, rec, http.StatusBadRequest)
	if strings.Contains(rec.Body.String(), "script") || p.Detail == nil || *p.Detail != detailMalformed {
		t.Errorf("body = %s, want the generic malformed-request detail", rec.Body)
	}
	if strings.Contains(logs.String(), "script") {
		t.Errorf("debug log = %s, want no part of the input", logs.String())
	}
	if findRecord(t, &logs, "malformed request")["error_type"] == nil {
		t.Errorf("debug log = %s, want the error type", logs.String())
	}
}
