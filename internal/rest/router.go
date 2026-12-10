package rest

import (
	"log/slog"
	"net/http"
	"slices"
)

// Details of the answers to requests that match no route.
const (
	detailNoRoute          = "No resource matches the request path."
	detailMethodNotAllowed = "The method is not allowed for this resource."
)

// Dependencies are what the HTTP layer needs from the rest of the
// application. The composition root provides them.
type Dependencies struct {
	// Logger receives the access log and the errors of failed requests.
	Logger *slog.Logger
	// Database is checked by the readiness probe.
	Database Pinger
}

// Router is the HTTP entry point of Escale: the middleware chain around every
// route of the API contract.
type Router struct {
	routes  *routeTable
	handler http.Handler
}

// NewRouter builds the router. Every route comes from the code generated from
// api/openapi.yaml, and Routes lists them, so a test can prove that no route
// is left undocumented.
//
// deps are the collaborators of the handlers. It returns the router.
func NewRouter(deps Dependencies) *Router {
	errs := errorResponder{logger: deps.Logger}
	api := &API{
		HealthHandler: NewHealthHandler(deps.Database, deps.Logger),
	}

	routes := &routeTable{ServeMux: http.NewServeMux()}
	HandlerWithOptions(
		NewStrictHandlerWithOptions(api, nil, StrictHTTPServerOptions{
			RequestErrorHandlerFunc:  errs.requestError,
			ResponseErrorHandlerFunc: errs.handlerError,
		}),
		StdHTTPServerOptions{BaseRouter: routes, ErrorHandlerFunc: errs.requestError},
	)

	rt := &Router{routes: routes}
	rt.handler = chain(http.HandlerFunc(rt.dispatch),
		withRequestID,
		logRequests(deps.Logger),
		recoverPanics(deps.Logger),
		setSecurityHeaders,
		limitBody(defaultMaxBodyBytes),
	)
	return rt
}

// ServeHTTP serves one request through the middleware chain.
func (rt *Router) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rt.handler.ServeHTTP(w, r)
}

// Routes returns the registered route patterns, such as "GET /healthz", sorted.
func (rt *Router) Routes() []string {
	patterns := slices.Clone(rt.routes.patterns)
	slices.Sort(patterns)
	return patterns
}

// dispatch sends r to the handler of its route. A request that matches no
// route gets a 404 problem, or a 405 problem with the Allow header when the
// path exists for other methods, instead of the mux's plain-text error.
//
// w and r are the response and request being served.
func (rt *Router) dispatch(w http.ResponseWriter, r *http.Request) {
	fallback, pattern := rt.routes.Handler(r)
	if pattern != "" {
		rt.routes.ServeHTTP(w, r)
		return
	}

	// The mux's own handler knows whether the path exists for other methods;
	// run it on a probe to learn its status and Allow header.
	probe := &statusProbe{header: http.Header{}}
	fallback.ServeHTTP(probe, r)
	if probe.code == http.StatusMethodNotAllowed {
		w.Header().Set("Allow", probe.header.Get("Allow"))
		writeProblem(w, newProblem(http.StatusMethodNotAllowed, detailMethodNotAllowed))
		return
	}
	writeProblem(w, newProblem(http.StatusNotFound, detailNoRoute))
}

// routeTable is the mux the generated code registers the routes on. It
// remembers every pattern registered.
type routeTable struct {
	*http.ServeMux
	patterns []string
}

// HandleFunc registers handler for pattern and records the pattern.
func (t *routeTable) HandleFunc(pattern string, handler func(http.ResponseWriter, *http.Request)) {
	t.patterns = append(t.patterns, pattern)
	t.ServeMux.HandleFunc(pattern, handler)
}

// Handle registers handler for pattern and records the pattern.
func (t *routeTable) Handle(pattern string, handler http.Handler) {
	t.patterns = append(t.patterns, pattern)
	t.ServeMux.Handle(pattern, handler)
}

// statusProbe is a response writer that keeps the headers and status written
// to it and discards the body.
type statusProbe struct {
	header http.Header
	code   int
}

// Header returns the headers written so far.
func (p *statusProbe) Header() http.Header {
	return p.header
}

// WriteHeader records the first status code.
func (p *statusProbe) WriteHeader(code int) {
	if p.code == 0 {
		p.code = code
	}
}

// Write discards b, recording an implicit 200 status on the first write.
// It returns len(b) and no error.
func (p *statusProbe) Write(b []byte) (int, error) {
	if p.code == 0 {
		p.code = http.StatusOK
	}
	return len(b), nil
}
