package rest

import (
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"
	"go.yaml.in/yaml/v3"

	"github.com/axeldegouyon/escale/api"
	"github.com/axeldegouyon/escale/internal/domain"
)

// contractPath is the API contract, relative to this package.
const contractPath = "../../api/openapi.yaml"

// operationMethods are the keys of an OpenAPI path item that are operations.
var operationMethods = []string{"get", "put", "post", "delete", "options", "head", "patch", "trace"}

// contractRoutes returns every operation of the contract as a mux pattern,
// such as "GET /healthz", sorted.
func contractRoutes(t *testing.T) []string {
	t.Helper()
	raw, err := os.ReadFile(contractPath)
	if err != nil {
		t.Fatalf("read the contract: %v", err)
	}
	var contract struct {
		Paths map[string]map[string]any `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &contract); err != nil {
		t.Fatalf("parse the contract: %v", err)
	}
	var routes []string
	for path, item := range contract.Paths {
		for key := range item {
			if slices.Contains(operationMethods, key) {
				routes = append(routes, strings.ToUpper(key)+" "+path)
			}
		}
	}
	slices.Sort(routes)
	return routes
}

// The rule kept from the conception: every route the server exposes is in
// api/openapi.yaml, and every operation there is served (US-05, US-40).
func TestEveryRouteIsInTheContract(t *testing.T) {
	router, _ := newTestRouter(t, nil)
	served := router.Routes()
	documented := contractRoutes(t)

	for _, route := range served {
		if !slices.Contains(documented, route) {
			t.Errorf("route %q is served but missing from %s", route, contractPath)
		}
	}
	for _, route := range documented {
		if !slices.Contains(served, route) {
			t.Errorf("operation %q is in %s but not served", route, contractPath)
		}
	}
}

// rootPaths are the only paths outside /v1: the probes, which orchestrators
// call at fixed addresses.
var rootPaths = []string{"/healthz", "/readyz"}

// unversionedPaths returns the paths of doc that are neither under /v1 nor
// a probe, sorted.
func unversionedPaths(doc *openapi3.T) []string {
	var found []string
	for _, path := range doc.Paths.InMatchingOrder() {
		if !strings.HasPrefix(path, "/v1/") && !slices.Contains(rootPaths, path) {
			found = append(found, path)
		}
	}
	slices.Sort(found)
	return found
}

// US-05: every operation is versioned under /v1, except the probes.
func TestEveryOperationIsVersioned(t *testing.T) {
	doc := mustLoadContract(t, api.OpenAPI)

	if found := unversionedPaths(doc); len(found) > 0 {
		t.Errorf("paths outside /v1: %v; version them, or list a new probe in rootPaths", found)
	}
}

// inputRuleBreaks returns a message for each request input of doc that the
// validation could not bound, sorted. The rules, from docs/README.md: every
// parameter and JSON body field has a type and bounds (maxLength or an enum
// for a string, a minimum and maximum for a number, maxItems for an array),
// an object refuses unknown properties, a format is one the server checks,
// and a body is JSON.
func inputRuleBreaks(doc *openapi3.T) []string {
	var found []string
	add := func(where, format string, args ...any) {
		found = append(found, where+": "+fmt.Sprintf(format, args...))
	}
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			where := method + " " + path
			for _, params := range []openapi3.Parameters{item.Parameters, op.Parameters} {
				for _, ref := range params {
					p := ref.Value
					if p.Schema == nil {
						add(where+" "+p.Name, "has no schema")
						continue
					}
					checkInputSchema(where+" "+p.Name, p.Schema, map[*openapi3.Schema]bool{}, add)
				}
			}
			if op.RequestBody == nil {
				continue
			}
			for mediaType, content := range op.RequestBody.Value.Content {
				if mediaType != "application/json" {
					add(where+" body", "is %s; only application/json bodies are validated", mediaType)
					continue
				}
				if content.Schema == nil {
					add(where+" body", "has no schema")
					continue
				}
				checkInputSchema(where+" body", content.Schema, map[*openapi3.Schema]bool{}, add)
			}
		}
	}
	slices.Sort(found)
	return found
}

// checkInputSchema reports through add every rule the schema at where breaks,
// and walks its items, properties and alternatives.
func checkInputSchema(where string, ref *openapi3.SchemaRef, seen map[*openapi3.Schema]bool, add func(where, format string, args ...any)) {
	s := ref.Value
	if seen[s] {
		return
	}
	seen[s] = true
	for _, alternatives := range []openapi3.SchemaRefs{s.AllOf, s.OneOf, s.AnyOf} {
		for i, alternative := range alternatives {
			checkInputSchema(fmt.Sprintf("%s[%d]", where, i), alternative, seen, add)
		}
	}
	if s.Const != nil || len(s.Enum) > 0 {
		return
	}
	var types []string
	if s.Type != nil {
		types = slices.DeleteFunc(s.Type.Slice(), func(t string) bool { return t == openapi3.TypeNull })
	}
	if len(types) == 0 && len(s.AllOf)+len(s.OneOf)+len(s.AnyOf) == 0 {
		add(where, "has no type")
	}
	for _, t := range types {
		switch t {
		case openapi3.TypeString:
			if s.MaxLength == nil {
				add(where, "has no maxLength")
			}
			if s.Format != "" && !slices.Contains(validatedFormats, s.Format) {
				add(where, "has the format %q, which the server does not check", s.Format)
			}
		case openapi3.TypeInteger, openapi3.TypeNumber:
			if s.Min == nil && s.ExclusiveMin.Value == nil {
				add(where, "has no minimum")
			}
			if s.Max == nil && s.ExclusiveMax.Value == nil {
				add(where, "has no maximum")
			}
		case openapi3.TypeArray:
			if s.MaxItems == nil {
				add(where, "has no maxItems")
			}
			if s.Items == nil {
				add(where, "has no items schema")
			} else {
				checkInputSchema(where+".items", s.Items, seen, add)
			}
		case openapi3.TypeObject:
			if s.AdditionalProperties.Has == nil || *s.AdditionalProperties.Has || s.AdditionalProperties.Schema != nil {
				add(where, "does not set additionalProperties: false")
			}
			for _, name := range slices.Sorted(maps.Keys(s.Properties)) {
				checkInputSchema(where+"."+name, s.Properties[name], seen, add)
			}
		}
	}
}

// US-05: every request input of the contract is bounded, so that the
// validation is an allow-list on every field.
func TestContractBoundsEveryRequestInput(t *testing.T) {
	for name, contract := range map[string][]byte{"api/openapi.yaml": api.OpenAPI, "the example operations": exampleContract(t)} {
		if found := inputRuleBreaks(mustLoadContract(t, contract)); len(found) > 0 {
			t.Errorf("%s breaks the request input rules:\n%s", name, strings.Join(found, "\n"))
		}
	}
}

// The checks above must catch each broken rule, or they would pass vacuously.
func TestContractRulesCatchEachBreak(t *testing.T) {
	raw, err := os.ReadFile("testdata/unbounded-operations.yaml")
	if err != nil {
		t.Fatalf("read the unbounded contract: %v", err)
	}
	doc := mustLoadContract(t, raw)

	want := []string{
		"POST /v1/unbounded/{id} body.any: has no type",
		"POST /v1/unbounded/{id} body.choice[1]: has no maximum",
		"POST /v1/unbounded/{id} body.choice[1]: has no minimum",
		"POST /v1/unbounded/{id} body.list: has no maxItems",
		"POST /v1/unbounded/{id} body.loose: does not set additionalProperties: false",
		"POST /v1/unbounded/{id} body.note: has no maxLength",
		"POST /v1/unbounded/{id} body: is text/plain; only application/json bodies are validated",
		"POST /v1/unbounded/{id} id: has no maximum",
		"POST /v1/unbounded/{id} q: has no maxLength",
		"POST /v1/unbounded/{id} raw: has no schema",
		"POST /v1/unbounded/{id} size: has no minimum",
		"POST /v1/unbounded/{id} when: has the format \"uri\", which the server does not check",
	}
	if got := inputRuleBreaks(doc); !slices.Equal(got, want) {
		t.Errorf("inputRuleBreaks() =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if got := unversionedPaths(doc); !slices.Equal(got, []string{"/unversioned"}) {
		t.Errorf("unversionedPaths() = %v, want [/unversioned]", got)
	}
}

// The pagination bounds of the contract are the domain's.
func TestPaginationBoundsMatchTheDomain(t *testing.T) {
	doc := mustLoadContract(t, api.OpenAPI)
	limit := doc.Components.Parameters["PageLimit"].Value.Schema.Value
	cursor := doc.Components.Parameters["PageCursor"].Value.Schema.Value
	next := doc.Components.Schemas["NextCursor"].Value

	if *limit.Min != 1 || *limit.Max != domain.MaxPageLimit || limit.Default != float64(domain.DefaultPageLimit) {
		t.Errorf("PageLimit is %v to %v, default %v; want 1 to %d, default %d", *limit.Min, *limit.Max, limit.Default, domain.MaxPageLimit, domain.DefaultPageLimit)
	}
	if *cursor.MaxLength != domain.MaxCursorLength || *next.MaxLength != domain.MaxCursorLength {
		t.Errorf("cursor maxLength = %d and %d, want %d", *cursor.MaxLength, *next.MaxLength, domain.MaxCursorLength)
	}
}

// mustLoadContract loads and checks an OpenAPI document, failing t when it
// is not valid.
func mustLoadContract(t *testing.T, contract []byte) *openapi3.T {
	t.Helper()
	doc, err := loadContract(contract)
	if err != nil {
		t.Fatalf("load the contract: %v", err)
	}
	return doc
}
