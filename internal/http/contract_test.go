package http

import (
	"os"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"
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
