package rest

import (
	"bytes"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/axeldegouyon/escale/internal/logging"
)

func TestRecoverPanicsAnswersInternalErrorWithoutDetails(t *testing.T) {
	var logs bytes.Buffer
	logger := logging.New(&logs, slog.LevelInfo)
	panicking := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("nil map write in ticket ESC-1042")
	})
	handler := chain(panicking, withRequestID, logRequests(logger), recoverPanics(logger))

	rec := serve(handler, http.MethodGet, "/boom", nil)

	p := decodeProblem(t, rec, http.StatusInternalServerError)
	if strings.Contains(rec.Body.String(), "ESC-1042") {
		t.Errorf("response leaks the panic: %s", rec.Body)
	}
	if p.Detail == nil || *p.Detail != detailInternal {
		t.Errorf("detail = %v, want %q", p.Detail, detailInternal)
	}
	report := findRecord(t, &logs, "handler panicked")
	if report["panic"] != "nil map write in ticket ESC-1042" || report["stack"] == "" || report["request_id"] == nil {
		t.Errorf("panic report = %v, want the panic value, the stack and the request ID", report)
	}
	if got := findRecord(t, &logs, "request")["status"]; got != float64(http.StatusInternalServerError) {
		t.Errorf("access log status = %v, want 500", got)
	}
}

// A handler that panics after describing its body, such as a file download,
// must not leave that description on the error answer.
func TestRecoverPanicsDropsTheHandlersBodyHeaders(t *testing.T) {
	handler := recoverPanics(logging.New(io.Discard, slog.LevelInfo))(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "52000")
		w.Header().Set("Content-Disposition", `attachment; filename="cv.pdf"`)
		w.Header().Set("Content-Encoding", "gzip")
		panic("failure while reading the file")
	}))

	rec := serve(handler, http.MethodGet, "/", nil)

	decodeProblem(t, rec, http.StatusInternalServerError)
	for _, name := range []string{"Content-Length", "Content-Disposition", "Content-Encoding"} {
		if got := rec.Header().Get(name); got != "" {
			t.Errorf("%s = %q, want it dropped from the problem answer", name, got)
		}
	}
}

func TestRecoverPanicsAbortsAResponseAlreadyStarted(t *testing.T) {
	logger := logging.New(io.Discard, slog.LevelInfo)
	handler := recoverPanics(logger)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		panic("failure after the status line")
	}))

	defer func() {
		recovered := recover()
		if err, ok := recovered.(error); !ok || !errors.Is(err, http.ErrAbortHandler) {
			t.Fatalf("recovered %v, want http.ErrAbortHandler so the server drops the connection", recovered)
		}
	}()
	serve(handler, http.MethodGet, "/", nil)
}

func TestRecoverPanicsLetsAnAbortThrough(t *testing.T) {
	var logs bytes.Buffer
	handler := recoverPanics(logging.New(&logs, slog.LevelInfo))(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic(http.ErrAbortHandler)
	}))

	defer func() {
		if recovered := recover(); recovered != http.ErrAbortHandler { //nolint:errorlint // the recovered value itself is compared
			t.Fatalf("recovered %v, want http.ErrAbortHandler", recovered)
		}
		if logs.Len() != 0 {
			t.Errorf("an abort was logged as a panic: %s", logs.String())
		}
	}()
	serve(handler, http.MethodGet, "/", nil)
}

func TestLimitBodyRefusesOversizedBodies(t *testing.T) {
	errs := errorResponder{logger: logging.New(io.Discard, slog.LevelInfo)}
	reader := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.ReadAll(r.Body); err != nil {
			errs.requestError(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handler := limitBody(16)(reader)

	small := httptest.NewRecorder()
	handler.ServeHTTP(small, httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/", strings.NewReader("short body")))
	large := httptest.NewRecorder()
	handler.ServeHTTP(large, httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/", strings.NewReader(strings.Repeat("x", 17))))

	if small.Code != http.StatusNoContent {
		t.Errorf("body under the limit: status = %d, want 204", small.Code)
	}
	decodeProblem(t, large, http.StatusRequestEntityTooLarge)
}

func TestResponseRecorderKeepsStreamingPossible(t *testing.T) {
	rec := httptest.NewRecorder()
	recorder := &responseRecorder{ResponseWriter: rec}

	if err := http.NewResponseController(recorder).Flush(); err != nil {
		t.Fatalf("Flush through the recorder: %v", err)
	}
	if !rec.Flushed {
		t.Fatal("the underlying writer was not flushed")
	}
	if recorder.status() != http.StatusOK {
		t.Errorf("status after a flush = %d, want 200", recorder.status())
	}
}
