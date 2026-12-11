package rest

import (
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"runtime/debug"
	"time"

	"github.com/axeldegouyon/escale/internal/logging"
)

// requestIDHeader carries the request ID between clients, proxies and Escale.
const requestIDHeader = "X-Request-ID"

// maxRequestIDLength bounds the length of an incoming request ID.
const maxRequestIDLength = 64

// unmatchedRoute stands for the route of a request that matched none.
const unmatchedRoute = "unmatched"

// otherMethod stands for any request method outside standardMethods in the metrics.
const otherMethod = "OTHER"

// standardMethods are the request methods the metrics record as they are.
// Any other method counts as otherMethod, so that a client cannot create new
// metric series at will.
var standardMethods = map[string]bool{
	http.MethodGet: true, http.MethodHead: true, http.MethodPost: true, http.MethodPut: true,
	http.MethodPatch: true, http.MethodDelete: true, http.MethodOptions: true,
}

// RequestObserver records the outcome of every request, for the metrics.
type RequestObserver interface {
	// ObserveRequest records one request: its method, one of the standard
	// methods or "OTHER"; its route pattern, such as "GET /healthz", or
	// "unmatched"; the status sent; and how long it took.
	ObserveRequest(method, route string, status int, duration time.Duration)
}

// representationHeaders describe the response body a handler meant to send.
// They are dropped before a panic is answered with a problem document, which
// they would misdescribe: a Content-Length would cut it short, and a
// Content-Disposition would turn it into a download.
var representationHeaders = []string{
	"Content-Length", "Content-Encoding", "Content-Disposition", "Content-Range",
	"Content-Language", "ETag", "Last-Modified",
}

// defaultMaxBodyBytes bounds every request body. Routes that accept larger
// bodies, such as attachment uploads (US-27), will get their own limit.
const defaultMaxBodyBytes = 1 << 20

// chain wraps h in middlewares. The first middleware is the outermost: it
// sees the request first and the response last.
//
// h is the innermost handler. It returns the wrapped handler.
func chain(h http.Handler, middlewares ...func(http.Handler) http.Handler) http.Handler {
	for i := len(middlewares) - 1; i >= 0; i-- {
		h = middlewares[i](h)
	}
	return h
}

// withRequestID gives each request an ID, stored in its context for the logs
// and echoed in the X-Request-ID response header. An incoming X-Request-ID is
// kept when it is a safe token, so a proxy or the host's back end can
// correlate its own logs; otherwise a random ID is generated.
//
// next is the handler to wrap. It returns the wrapped handler.
func withRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get(requestIDHeader)
		if !isSafeRequestID(id) {
			id = rand.Text()
		}
		w.Header().Set(requestIDHeader, id)
		next.ServeHTTP(w, r.WithContext(logging.WithRequestID(r.Context(), id)))
	})
}

// isSafeRequestID reports whether id is 1 to 64 characters from the
// allow-list: ASCII letters, digits, '.', '_' and '-'.
func isSafeRequestID(id string) bool {
	if id == "" || len(id) > maxRequestIDLength {
		return false
	}
	for _, c := range id {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '.', c == '_', c == '-':
		default:
			return false
		}
	}
	return true
}

// logRequests writes one log line per request with its method, route
// pattern, status, response size and duration, even when the response is
// aborted. It logs the route pattern, never the path or the query string,
// which may hold identifiers or tokens, and never the client's IP address.
//
// logger receives the lines. It returns the middleware.
func logRequests(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			recorder := recorderFor(w)
			defer func() {
				logger.LogAttrs(r.Context(), slog.LevelInfo, "request",
					slog.String("method", r.Method),
					slog.String("route", routeOf(r)),
					slog.Int("status", recorder.status()),
					slog.Int64("bytes", recorder.bytes),
					slog.Float64("duration_ms", float64(time.Since(start).Microseconds())/1000),
				)
			}()
			next.ServeHTTP(recorder, r)
		})
	}
}

// measureRequests reports every request to observer once it is answered,
// even when the response is aborted. Like the access log, it reports the
// route pattern, never the path, and it reports unusual methods as "OTHER":
// every label value comes from a short, fixed list.
//
// observer records the requests. It returns the middleware.
func measureRequests(observer RequestObserver) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			recorder := recorderFor(w)
			defer func() {
				method := r.Method
				if !standardMethods[method] {
					method = otherMethod
				}
				observer.ObserveRequest(method, routeOf(r), recorder.status(), time.Since(start))
			}()
			next.ServeHTTP(recorder, r)
		})
	}
}

// routeOf returns the route pattern the router matched for r, such as
// "GET /healthz", or "unmatched". The router stores the pattern on the
// request it receives; it is r itself as long as no middleware between them
// replaces the request, which none does.
func routeOf(r *http.Request) string {
	if r.Pattern == "" {
		return unmatchedRoute
	}
	return r.Pattern
}

// recoverPanics turns a panic in a handler into a 500 problem response and an
// error log with the stack trace, so one faulty request cannot stop the
// server. http.ErrAbortHandler is raised again: it is the standard way for a
// handler to abort its response.
//
// logger receives the panic reports. It returns the middleware.
func recoverPanics(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			recorder := recorderFor(w)
			defer func() {
				recovered := recover()
				if recovered == nil {
					return
				}
				if err, ok := recovered.(error); ok && errors.Is(err, http.ErrAbortHandler) {
					panic(recovered)
				}
				logger.ErrorContext(r.Context(), "handler panicked",
					"panic", fmt.Sprint(recovered), "stack", string(debug.Stack()))
				if !recorder.wroteHeader() {
					header := recorder.Header()
					for _, name := range representationHeaders {
						header.Del(name)
					}
					writeProblem(recorder, newProblem(http.StatusInternalServerError, detailInternal))
					return
				}
				// The status line is already sent and cannot change: abort the
				// response rather than let a truncated one look complete.
				panic(http.ErrAbortHandler)
			}()
			next.ServeHTTP(recorder, r)
		})
	}
}

// setSecurityHeaders adds the headers that keep browsers from misusing API
// responses: no MIME sniffing, no framing, no referrer, and no caching of
// responses that may hold personal data. A route whose response may be
// cached, such as the public announcements, overrides Cache-Control.
//
// next is the handler to wrap. It returns the wrapped handler.
func setSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := w.Header()
		header.Set("X-Content-Type-Options", "nosniff")
		header.Set("X-Frame-Options", "DENY")
		header.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		header.Set("Referrer-Policy", "no-referrer")
		header.Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

// limitBody caps request bodies at limit bytes. Reading past the limit fails
// with *http.MaxBytesError, which the error handlers answer with a 413.
//
// limit is the maximum body size in bytes. It returns the middleware.
func limitBody(limit int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Body = http.MaxBytesReader(w, r.Body, limit)
			next.ServeHTTP(w, r)
		})
	}
}

// responseRecorder remembers the status and size of a response while passing
// it through. It keeps streaming possible: Flush and Unwrap reach the
// underlying writer, as http.ResponseController expects.
type responseRecorder struct {
	http.ResponseWriter
	code  int
	bytes int64
}

// WriteHeader records the first final status code and sends it.
func (r *responseRecorder) WriteHeader(code int) {
	if r.code == 0 && code >= http.StatusOK {
		r.code = code
	}
	r.ResponseWriter.WriteHeader(code)
}

// Write sends b, recording an implicit 200 status on the first write.
// It returns the number of bytes written and the underlying writer's error.
func (r *responseRecorder) Write(b []byte) (int, error) {
	if r.code == 0 {
		r.code = http.StatusOK
	}
	n, err := r.ResponseWriter.Write(b)
	r.bytes += int64(n)
	return n, err
}

// Flush sends any buffered data to the client, for streamed responses.
func (r *responseRecorder) Flush() {
	if r.code == 0 {
		r.code = http.StatusOK
	}
	_ = http.NewResponseController(r.ResponseWriter).Flush()
}

// Unwrap returns the underlying writer, for http.ResponseController.
func (r *responseRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

// recorderFor returns the recorder an outer middleware already put around w,
// or a new one: the access log, the metrics and the panic recovery all read
// the same record of a response, made once.
//
// w is the response writer a middleware received. It returns the recorder
// to pass on.
func recorderFor(w http.ResponseWriter) *responseRecorder {
	if recorder, ok := w.(*responseRecorder); ok {
		return recorder
	}
	return &responseRecorder{ResponseWriter: w}
}

// wroteHeader reports whether the status line has been sent.
func (r *responseRecorder) wroteHeader() bool {
	return r.code != 0
}

// status returns the status sent, or 200 when the handler wrote nothing.
func (r *responseRecorder) status() int {
	if r.code == 0 {
		return http.StatusOK
	}
	return r.code
}
