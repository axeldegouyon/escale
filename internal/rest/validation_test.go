package rest

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"go.yaml.in/yaml/v3"

	"github.com/axeldegouyon/escale/api"
	"github.com/axeldegouyon/escale/internal/logging"
)

// exampleContract returns api/openapi.yaml with the operations of
// testdata/example-operations.yaml added, so that the tests validate requests
// against the real shared components, such as the pagination parameters.
func exampleContract(t testing.TB) []byte {
	t.Helper()
	var contract map[string]any
	if err := yaml.Unmarshal(api.OpenAPI, &contract); err != nil {
		t.Fatalf("parse the contract: %v", err)
	}
	raw, err := os.ReadFile("testdata/example-operations.yaml")
	if err != nil {
		t.Fatalf("read the example operations: %v", err)
	}
	var examples struct {
		Paths   map[string]any `yaml:"paths"`
		Schemas map[string]any `yaml:"schemas"`
	}
	if err := yaml.Unmarshal(raw, &examples); err != nil {
		t.Fatalf("parse the example operations: %v", err)
	}
	paths := contract["paths"].(map[string]any)
	for path, item := range examples.Paths {
		paths[path] = item
	}
	schemas := contract["components"].(map[string]any)["schemas"].(map[string]any)
	for name, schema := range examples.Schemas {
		schemas[name] = schema
	}
	merged, err := yaml.Marshal(contract)
	if err != nil {
		t.Fatalf("write the example contract: %v", err)
	}
	return merged
}

// exampleServer serves the example operations behind the request validation.
type exampleServer struct {
	handler http.Handler
	logs    *bytes.Buffer
	// reached holds the body each request that got past validation carried.
	reached []string
}

// newExampleServer returns the example operations behind the validation and
// a 1 KiB body limit.
func newExampleServer(t *testing.T) *exampleServer {
	t.Helper()
	s := &exampleServer{logs: &bytes.Buffer{}}
	validator, err := newRequestValidator(exampleContract(t), logging.New(s.logs, slog.LevelDebug))
	if err != nil {
		t.Fatalf("newRequestValidator() error = %v", err)
	}
	mux := http.NewServeMux()
	reach := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		s.reached = append(s.reached, string(body))
		w.WriteHeader(http.StatusNoContent)
	})
	for _, pattern := range []string{"GET /v1/examples", "PUT /v1/examples/{id}"} {
		h, err := validator.wrap(pattern, reach)
		if err != nil {
			t.Fatalf("wrap(%q) error = %v", pattern, err)
		}
		mux.Handle(pattern, h)
	}
	s.handler = limitBody(1024)(mux)
	return s
}

// send serves one request and returns the response.
func (s *exampleServer) send(method, target, contentType, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(context.Background(), method, target, strings.NewReader(body))
	if body == "" {
		req = httptest.NewRequestWithContext(context.Background(), method, target, nil)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	rec := httptest.NewRecorder()
	s.handler.ServeHTTP(rec, req)
	return rec
}

// put sends body as JSON to the example with id 1.
func (s *exampleServer) put(body string) *httptest.ResponseRecorder {
	return s.send(http.MethodPut, "/v1/examples/1", "application/json", body)
}

// invalidFields checks that rec is a 422 problem and returns its field
// errors as "field: reason", sorted.
func invalidFields(t *testing.T, rec *httptest.ResponseRecorder) []string {
	t.Helper()
	p := decodeProblem(t, rec, http.StatusUnprocessableEntity)
	if p.Errors == nil {
		t.Fatalf("problem lists no fields: %s", rec.Body)
	}
	var fields []string
	for _, f := range *p.Errors {
		fields = append(fields, f.Field+": "+f.Reason)
	}
	slices.Sort(fields)
	return fields
}

const validExample = `{"name":"ana","email":"ana@example.com","kind":"question","priority":2,"tags":["a"],"address":{"city":"Lyon"}}`

func TestValidRequestReachesItsHandlerUnchanged(t *testing.T) {
	s := newExampleServer(t)

	rec := s.send(http.MethodPut, "/v1/examples/1?dry_run=true", "application/json; charset=utf-8", validExample)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204 (body %s)", rec.Code, rec.Body)
	}
	if len(s.reached) != 1 || s.reached[0] != validExample {
		t.Errorf("the handler read %q, want the body as sent", s.reached)
	}
}

// US-05: every body field is checked against the contract by allow-list.
func TestInvalidBodyFieldsAreListed(t *testing.T) {
	tests := []struct {
		name string
		body string
		want []string
	}{
		{"required fields missing", `{}`, []string{"email: is required", "name: is required"}},
		{"string too long", `{"name":"abcdefghijklmnopqrstu","email":"ana@example.com"}`, []string{"name: must be at most 20 characters"}},
		{"string too short", `{"name":"","email":"ana@example.com"}`, []string{"name: must be at least 1 character", "name: must match the pattern ^[a-z ]+$"}},
		{"pattern", `{"name":"ANA","email":"ana@example.com"}`, []string{"name: must match the pattern ^[a-z ]+$"}},
		{"email without domain", `{"name":"ana","email":"ana"}`, []string{"email: must be a valid email"}},
		{"email with a display name", `{"name":"ana","email":"Ana <ana@example.com>"}`, []string{"email: must be a valid email"}},
		{"enum", `{"name":"ana","email":"ana@example.com","kind":"refund"}`, []string{`kind: must be one of "question", "incident"`}},
		{"integer over the maximum", `{"name":"ana","email":"ana@example.com","priority":7}`, []string{"priority: must be at most 3"}},
		{"wrong type", `{"name":"ana","email":"ana@example.com","priority":"high"}`, []string{"priority: must be an integer"}},
		{"too many items", `{"name":"ana","email":"ana@example.com","tags":["a","b","c","d"]}`, []string{"tags: must have at most 3 items"}},
		{"item too long", `{"name":"ana","email":"ana@example.com","tags":["a","abcdefghijk"]}`, []string{"tags.1: must be at most 10 characters"}},
		{"nested field", `{"name":"ana","email":"ana@example.com","address":{"city":"` + strings.Repeat("x", 51) + `"}}`, []string{"address.city: must be at most 50 characters"}},
		{"unknown property", `{"name":"ana","email":"ana@example.com","admin":true}`, []string{"admin: is not allowed"}},
		{"unknown nested property", `{"name":"ana","email":"ana@example.com","address":{"zip":"69001"}}`, []string{"address.zip: is not allowed"}},
		{"unknown property with markup", `{"name":"ana","email":"ana@example.com","<img src=x>":1}`, []string{"*: is not allowed"}},
		{"not an object", `["ana"]`, []string{"body: must be an object"}},
		{"null body", `null`, []string{"body: must be an object"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := newExampleServer(t)

			got := invalidFields(t, s.put(tt.body))

			want := slices.Sorted(slices.Values(tt.want))
			if !slices.Equal(got, want) {
				t.Errorf("fields = %q, want %q", got, want)
			}
			if len(s.reached) != 0 {
				t.Error("the handler ran on an invalid request")
			}
		})
	}
}

// US-05: an invalid value is never quoted back, and only field names reach the log.
func TestValidationNeverEchoesTheValues(t *testing.T) {
	s := newExampleServer(t)

	rec := s.put(`{"name":"<script>SECRET-1</script>","email":"SECRET-2","kind":"SECRET-3","tags":["SECRET-4-LONG"]}`)

	decodeProblem(t, rec, http.StatusUnprocessableEntity)
	if strings.Contains(rec.Body.String(), "SECRET") || strings.Contains(rec.Body.String(), "script") {
		t.Errorf("the answer quotes the input: %s", rec.Body)
	}
	if strings.Contains(s.logs.String(), "SECRET") {
		t.Errorf("the log holds the input:\n%s", s.logs)
	}
	record := findRecord(t, s.logs, "request refused by validation")
	if fmt.Sprint(record["fields"]) != "[email kind name name tags.0]" {
		t.Errorf("logged fields = %v, want the names of the invalid fields", record["fields"])
	}
}

func TestInvalidParametersAreListed(t *testing.T) {
	tests := []struct {
		name   string
		method string
		target string
		want   []string
	}{
		{"path parameter under the minimum", http.MethodPut, "/v1/examples/0", []string{"id: must be at least 1"}},
		{"path parameter of the wrong type", http.MethodPut, "/v1/examples/abc", []string{"id: must be an integer"}},
		{"query parameter of the wrong type", http.MethodPut, "/v1/examples/1?dry_run=maybe", []string{"dry_run: must be a boolean"}},
		{"unknown query parameter", http.MethodPut, "/v1/examples/1?admin=1", []string{"admin: is not a parameter of this operation"}},
		{"unknown query parameter with markup", http.MethodPut, "/v1/examples/1?%3Cb%3E=1", []string{"*: is not a parameter of this operation"}},
		{"limit zero", http.MethodGet, "/v1/examples?limit=0", []string{"limit: must be at least 1"}},
		{"limit over the maximum", http.MethodGet, "/v1/examples?limit=101", []string{"limit: must be at most 100"}},
		{"limit not a number", http.MethodGet, "/v1/examples?limit=ten", []string{"limit: must be an integer"}},
		{"cursor with other characters", http.MethodGet, "/v1/examples?cursor=a%2Fb", []string{"cursor: must match the pattern ^[A-Za-z0-9_-]+$"}},
		{"cursor too long", http.MethodGet, "/v1/examples?cursor=" + strings.Repeat("a", 513), []string{"cursor: must be at most 512 characters"}},
		{"empty cursor", http.MethodGet, "/v1/examples?cursor=", []string{"cursor: must be at least 1 character", "cursor: must match the pattern ^[A-Za-z0-9_-]+$"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := newExampleServer(t)
			body := ""
			if tt.method == http.MethodPut {
				body = validExample
			}

			got := invalidFields(t, s.send(tt.method, tt.target, "application/json", body))

			if !slices.Equal(got, tt.want) {
				t.Errorf("fields = %q, want %q", got, tt.want)
			}
		})
	}
}

// US-05: a list takes a cursor and a bounded limit.
func TestPaginationParametersAreAccepted(t *testing.T) {
	s := newExampleServer(t)

	for _, target := range []string{"/v1/examples", "/v1/examples?limit=1", "/v1/examples?limit=100&cursor=eyJpZCI6MX0_-"} {
		if rec := s.send(http.MethodGet, target, "", ""); rec.Code != http.StatusNoContent {
			t.Errorf("GET %s: status = %d, want 204 (body %s)", target, rec.Code, rec.Body)
		}
	}
}

func TestBodyMediaTypeAndPresenceAreChecked(t *testing.T) {
	tests := []struct {
		name        string
		method      string
		target      string
		contentType string
		body        string
		status      int
	}{
		{"text body", http.MethodPut, "/v1/examples/1", "text/plain", "ana", http.StatusUnsupportedMediaType},
		{"no media type", http.MethodPut, "/v1/examples/1", "", validExample, http.StatusUnsupportedMediaType},
		{"broken media type", http.MethodPut, "/v1/examples/1", "application/json; charset", validExample, http.StatusUnsupportedMediaType},
		{"malformed JSON", http.MethodPut, "/v1/examples/1", "application/json", `{"name":`, http.StatusBadRequest},
		{"trailing data", http.MethodPut, "/v1/examples/1", "application/json", validExample + `{}`, http.StatusBadRequest},
		{"body over the limit", http.MethodPut, "/v1/examples/1", "application/json", `{"name":"` + strings.Repeat("a", 2048) + `"}`, http.StatusRequestEntityTooLarge},
		{"required body missing", http.MethodPut, "/v1/examples/1", "application/json", "", http.StatusUnprocessableEntity},
		{"body on an operation without one", http.MethodGet, "/v1/examples", "application/json", "{}", http.StatusUnprocessableEntity},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := newExampleServer(t)

			rec := s.send(tt.method, tt.target, tt.contentType, tt.body)

			p := decodeProblem(t, rec, tt.status)
			if strings.Contains(rec.Body.String(), "ana") || strings.Contains(rec.Body.String(), "aaaa") {
				t.Errorf("the answer quotes the input: %s", rec.Body)
			}
			if tt.status == http.StatusBadRequest && (p.Detail == nil || *p.Detail != detailMalformed) {
				t.Errorf("detail = %v, want %q", p.Detail, detailMalformed)
			}
			if len(s.reached) != 0 {
				t.Error("the handler ran on a refused request")
			}
		})
	}
}

// A body sent in chunks has no length: it is found by reading it.
func TestChunkedBodiesAreChecked(t *testing.T) {
	s := newExampleServer(t)
	chunked := func(method, target, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(context.Background(), method, target, strings.NewReader(body))
		req.ContentLength = -1
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		s.handler.ServeHTTP(rec, req)
		return rec
	}

	if got := invalidFields(t, chunked(http.MethodGet, "/v1/examples", "{}")); !slices.Equal(got, []string{"body: is not accepted by this operation"}) {
		t.Errorf("chunked body on GET: fields = %q", got)
	}
	if rec := chunked(http.MethodGet, "/v1/examples", ""); rec.Code != http.StatusNoContent {
		t.Errorf("empty chunked body on GET: status = %d, want 204", rec.Code)
	}
	if rec := chunked(http.MethodPut, "/v1/examples/1", validExample); rec.Code != http.StatusNoContent {
		t.Fatalf("chunked valid body: status = %d, want 204 (body %s)", rec.Code, rec.Body)
	}
	if s.reached[len(s.reached)-1] != validExample {
		t.Errorf("the handler read %q, want the whole body, first byte included", s.reached[len(s.reached)-1])
	}
}

// A body that breaks many rules gets a bounded answer.
func TestFieldErrorsAreCapped(t *testing.T) {
	s := newExampleServer(t)
	extra := make([]string, 0, 50)
	for i := range 50 {
		extra = append(extra, fmt.Sprintf(`"extra_%02d":1`, i))
	}

	got := invalidFields(t, s.put(`{"name":"ana","email":"ana@example.com",`+strings.Join(extra, ",")+`}`))

	if len(got) != maxFieldErrors {
		t.Errorf("%d field errors, want %d", len(got), maxFieldErrors)
	}
}

func TestWrapRefusesARouteOutsideTheContract(t *testing.T) {
	validator, err := newRequestValidator(api.OpenAPI, logging.New(io.Discard, slog.LevelInfo))
	if err != nil {
		t.Fatalf("newRequestValidator() error = %v", err)
	}

	if _, err := validator.wrap("GET /v1/undocumented", http.NotFoundHandler()); err == nil {
		t.Error("wrap() accepted a route that is not in the contract")
	}
}

func TestNewRequestValidatorRefusesABrokenContract(t *testing.T) {
	for name, contract := range map[string]string{
		"not YAML":        "openapi: [",
		"missing info":    "openapi: 3.1.0\npaths: {}\n",
		"dangling $ref":   "openapi: 3.1.0\ninfo: {title: t, version: '1'}\npaths:\n  /x:\n    get:\n      responses:\n        '200': {$ref: '#/components/responses/Nope'}\n",
		"invalid pattern": "openapi: 3.1.0\ninfo: {title: t, version: '1'}\npaths:\n  /x:\n    get:\n      parameters:\n        - {name: q, in: query, schema: {type: string, pattern: '['}}\n      responses:\n        '200': {description: ok}\n",
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := newRequestValidator([]byte(contract), logging.New(io.Discard, slog.LevelInfo)); err == nil {
				t.Error("newRequestValidator() accepted a broken contract")
			}
		})
	}
}

// The router validates the real routes too.
func TestRouterValidatesEveryRoute(t *testing.T) {
	router, _ := newTestRouter(t, nil)

	if got := invalidFields(t, serve(router, http.MethodGet, "/healthz?verbose=1", nil)); !slices.Equal(got, []string{"verbose: is not a parameter of this operation"}) {
		t.Errorf("fields = %q", got)
	}
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/readyz", strings.NewReader("{}"))
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if got := invalidFields(t, rec); !slices.Equal(got, []string{"body: is not accepted by this operation"}) {
		t.Errorf("fields = %q", got)
	}
	if rec := serve(router, http.MethodHead, "/healthz", nil); rec.Code != http.StatusOK {
		t.Errorf("HEAD /healthz: status = %d, want 200", rec.Code)
	}
}

func TestValidateEmail(t *testing.T) {
	for _, valid := range []string{"ana@example.com", "ana.b+tag@sub.example.org", "a@b"} {
		if err := validateEmail(valid); err != nil {
			t.Errorf("validateEmail(%q) = %v, want nil", valid, err)
		}
	}
	for _, invalid := range []string{"", "ana", "@example.com", "ana@", "Ana <ana@example.com>", "ana@example.com (Ana)", " ana@example.com", "ana@exa mple.com"} {
		if err := validateEmail(invalid); err == nil {
			t.Errorf("validateEmail(%q) = nil, want an error", invalid)
		}
	}
}

func TestCountWritesPlurals(t *testing.T) {
	for _, tt := range []struct {
		n    int
		noun string
		want string
	}{{1, "item", "1 item"}, {3, "item", "3 items"}, {0, "character", "0 characters"}, {2, "property", "2 properties"}} {
		if got := count(tt.n, tt.noun); got != tt.want {
			t.Errorf("count(%d, %q) = %q, want %q", tt.n, tt.noun, got, tt.want)
		}
	}
}

// A body nested deeper than any operation needs is refused before it is
// decoded, so its cost stays small.
func TestDeeplyNestedBodiesAreRefused(t *testing.T) {
	s := newExampleServer(t)
	deep := `{"name":"ana","email":"ana@example.com","address":` + strings.Repeat(`{"city":`, maxBodyDepth) + `"x"` + strings.Repeat(`}`, maxBodyDepth) + `}`

	got := invalidFields(t, s.put(deep))

	want := []string{fmt.Sprintf("body: must not nest arrays and objects more than %d levels deep", maxBodyDepth)}
	if !slices.Equal(got, want) {
		t.Errorf("fields = %q, want %q", got, want)
	}
}

func TestJSONShapeSkipsStrings(t *testing.T) {
	tests := []struct {
		json   string
		depth  int
		values int
	}{
		{`{"a":[1,2]}`, 2, 2},
		{`{"a":[1,{}]}`, 3, 2},
		{`[[[1]]]`, 3, 1},
		{`{"a":"[[[,,,"}`, 1, 1},
		{`{"a":"\"[[[,,,"}`, 1, 1},
		{`{"a":"\\",` + `"b":[[[1,2]]]}`, 4, 3},
	}
	for _, tt := range tests {
		if depth, values := jsonShape([]byte(tt.json)); depth != tt.depth || values != tt.values {
			t.Errorf("jsonShape(%s) = %d, %d; want %d, %d", tt.json, depth, values, tt.depth, tt.values)
		}
	}
}

// A body with more values than any operation needs is refused before it is
// decoded.
func TestBodiesWithTooManyValuesAreRefused(t *testing.T) {
	validator, err := newRequestValidator(exampleContract(t), logging.New(io.Discard, slog.LevelInfo))
	if err != nil {
		t.Fatalf("newRequestValidator() error = %v", err)
	}
	h, err := validator.wrap("PUT /v1/examples/{id}", http.NotFoundHandler())
	if err != nil {
		t.Fatalf("wrap() error = %v", err)
	}
	body := `{"name":"ana","email":"ana@example.com","tags":[` + strings.TrimSuffix(strings.Repeat(`1,`, maxBodyValues), ",") + `]}`
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPut, "/v1/examples/1", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.SetPathValue("id", "1")
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	want := []string{fmt.Sprintf("body: must not hold more than %d values", maxBodyValues)}
	if got := invalidFields(t, rec); !slices.Equal(got, want) {
		t.Errorf("fields = %q, want %q", got, want)
	}
}

// The same request always gets the same answer, though the schema engine
// reports failures in no fixed order.
func TestFieldErrorsComeInAFixedOrder(t *testing.T) {
	s := newExampleServer(t)
	extra := make([]string, 0, 50)
	for i := range 50 {
		extra = append(extra, fmt.Sprintf(`"extra_%02d":1`, i))
	}
	body := `{"name":"ANA","email":"x","kind":"refund",` + strings.Join(extra, ",") + `}`

	first := s.put(body).Body.String()
	for range 20 {
		if again := s.put(body).Body.String(); again != first {
			t.Fatalf("answers differ:\n%s\n%s", first, again)
		}
	}
	got := invalidFields(t, s.put(body))
	if got[0] != "email: must be a valid email" || got[len(got)-1] != "extra_18: is not allowed" {
		t.Errorf("fields = %q, want the first %d by field", got, maxFieldErrors)
	}
}

func TestFieldErrorListKeepsTheFirstErrorsOnce(t *testing.T) {
	var list fieldErrorList
	for i := 99; i >= 0; i-- {
		list.add(FieldError{Field: fmt.Sprintf("f%02d", i), Reason: "is not allowed"})
		list.add(FieldError{Field: fmt.Sprintf("f%02d", i), Reason: "is not allowed"})
	}

	got := list.sorted()

	if len(got) != maxFieldErrors || got[0].Field != "f00" || got[maxFieldErrors-1].Field != fmt.Sprintf("f%02d", maxFieldErrors-1) {
		t.Errorf("kept = %v, want f00 to f%02d once each", got, maxFieldErrors-1)
	}
}

// Invalid parameters and body fields come in one answer.
func TestParameterAndBodyErrorsAreListedTogether(t *testing.T) {
	s := newExampleServer(t)

	got := invalidFields(t, s.send(http.MethodPut, "/v1/examples/0?admin=1", "application/json", `{"name":"ana","email":"x"}`))

	want := []string{"admin: is not a parameter of this operation", "email: must be a valid email", "id: must be at least 1"}
	if !slices.Equal(got, want) {
		t.Errorf("fields = %q, want %q", got, want)
	}
}

func TestClientName(t *testing.T) {
	for name, want := range map[string]string{
		"dry_run": "dry_run", "a-b": "a-b", "": "*", "<b>": "*", "a.b": "*", "é": "*",
		strings.Repeat("a", 64): strings.Repeat("a", 64), strings.Repeat("a", 65): "*",
	} {
		if got := clientName(name); got != want {
			t.Errorf("clientName(%q) = %q, want %q", name, got, want)
		}
	}
}

// BenchmarkHostileBody measures the worst body found: 1 MB of array items
// that each break the schema, just under the bound on values, which a
// larger body hits first. Run with go test -bench HostileBody.
func BenchmarkHostileBody(b *testing.B) {
	validator, err := newRequestValidator(exampleContract(b), logging.New(io.Discard, slog.LevelInfo))
	if err != nil {
		b.Fatal(err)
	}
	h, err := validator.wrap("PUT /v1/examples/{id}", http.NotFoundHandler())
	if err != nil {
		b.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.Handle("PUT /v1/examples/{id}", h)
	handler := limitBody(defaultMaxBodyBytes)(mux)
	body := `{"name":"ana","email":"ana@example.com","tags":[` + strings.TrimSuffix(strings.Repeat(`1,`, maxBodyValues-3), ",") + `]}`
	for b.Loop() {
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPut, "/v1/examples/1", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnprocessableEntity {
			b.Fatalf("status = %d", rec.Code)
		}
	}
}

// The validator is shared by every request in flight: parameters, bodies and
// errors must be checked concurrently without a data race (run with -race).
func TestValidationIsSafeForConcurrentRequests(t *testing.T) {
	validator, err := newRequestValidator(exampleContract(t), logging.New(io.Discard, slog.LevelDebug))
	if err != nil {
		t.Fatalf("newRequestValidator() error = %v", err)
	}
	mux := http.NewServeMux()
	for _, pattern := range []string{"GET /v1/examples", "PUT /v1/examples/{id}"} {
		h, err := validator.wrap(pattern, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
		}))
		if err != nil {
			t.Fatalf("wrap(%q) error = %v", pattern, err)
		}
		mux.Handle(pattern, h)
	}
	requests := []struct {
		method, target, body string
		want                 int
	}{
		{http.MethodPut, "/v1/examples/1", validExample, http.StatusNoContent},
		{http.MethodPut, "/v1/examples/0?dry_run=maybe", `{"name":"","email":"no","tags":[1]}`, http.StatusUnprocessableEntity},
		{http.MethodGet, "/v1/examples?limit=10&cursor=abc", "", http.StatusNoContent},
		{http.MethodGet, "/v1/examples?limit=ten", "", http.StatusUnprocessableEntity},
	}

	const workers = 8
	failures := make(chan string, workers*len(requests)*20)
	var wg sync.WaitGroup
	for range workers {
		wg.Go(func() {
			for range 20 {
				for _, r := range requests {
					var body io.Reader
					if r.body != "" {
						body = strings.NewReader(r.body)
					}
					req := httptest.NewRequestWithContext(context.Background(), r.method, r.target, body)
					req.Header.Set("Content-Type", "application/json")
					rec := httptest.NewRecorder()
					mux.ServeHTTP(rec, req)
					if rec.Code != r.want {
						failures <- fmt.Sprintf("%s %s: status = %d, want %d", r.method, r.target, rec.Code, r.want)
					}
				}
			}
		})
	}
	wg.Wait()
	close(failures)
	for f := range failures {
		t.Error(f)
	}
}
