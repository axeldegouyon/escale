package architecture

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// module is the module path; imports under it are internal to Escale.
const module = "github.com/axeldegouyon/escale"

// moduleRoot is the module's directory, relative to this package.
const moduleRoot = "../.."

// rule states what the files of one layer may import.
type rule struct {
	// layer is the module-relative directory of the layer, such as "internal/domain".
	layer string
	// mayImport lists the module-relative prefixes the layer may import,
	// besides its own packages.
	mayImport []string
	// stdlibOnly refuses every third-party import.
	stdlibOnly bool
	// forbidden lists import path prefixes the layer may not use.
	forbidden []string
}

// rules are the layer rules of docs/architecture.md: the domain depends on
// nothing outside itself, the application on the domain only, the HTTP layer
// never reaches an adapter or its library (the database driver, Prometheus)
// and is the only one to read the API contract, and adapters never reach the
// application or HTTP layers. Only cmd/escale, the composition root, may
// import everything.
var rules = []rule{
	{layer: "internal/domain", stdlibOnly: true, forbidden: []string{"net/http", "database/sql"}},
	{layer: "internal/app", mayImport: []string{"internal/domain"}, forbidden: []string{"net/http", "database/sql", "github.com/jackc/pgx", "github.com/prometheus", "github.com/getkin"}},
	{layer: "internal/rest", mayImport: []string{"internal/domain", "internal/app", "internal/logging", "api"}, forbidden: []string{"database/sql", "github.com/jackc/pgx", "github.com/prometheus"}},
	{layer: "internal/infra", mayImport: []string{"internal/domain", "internal/logging"}},
	{layer: "internal/config", stdlibOnly: true},
	{layer: "internal/logging", stdlibOnly: true},
}

// testOnlyImports are the module-relative prefixes any test file may import.
var testOnlyImports = []string{"internal/testutil", "migrations"}

// ruleFor returns the rule of the layer that contains dir, a module-relative
// directory, and false when no rule applies to it.
func ruleFor(dir string) (rule, bool) {
	for _, r := range rules {
		if dir == r.layer || strings.HasPrefix(dir, r.layer+"/") {
			return r, true
		}
	}
	return rule{}, false
}

// hasPathPrefix reports whether path is prefix or lies under it.
func hasPathPrefix(path, prefix string) bool {
	return path == prefix || strings.HasPrefix(path, prefix+"/")
}

// violations returns a message for each import of a file that breaks r.
//
// imports are the import paths of the file; isTest marks a _test.go file,
// which may also import the test helpers.
func violations(r rule, imports []string, isTest bool) []string {
	var found []string
	for _, imp := range imports {
		for _, prefix := range r.forbidden {
			if hasPathPrefix(imp, prefix) {
				found = append(found, imp+" is forbidden in "+r.layer)
			}
		}
		if internal, ok := strings.CutPrefix(imp, module+"/"); ok {
			allowed := hasPathPrefix(internal, r.layer)
			for _, prefix := range r.mayImport {
				allowed = allowed || hasPathPrefix(internal, prefix)
			}
			if isTest {
				for _, prefix := range testOnlyImports {
					allowed = allowed || hasPathPrefix(internal, prefix)
				}
			}
			if !allowed {
				found = append(found, r.layer+" may not import "+internal)
			}
			continue
		}
		isStdlib := !strings.Contains(strings.Split(imp, "/")[0], ".")
		if !isStdlib && r.stdlibOnly {
			found = append(found, r.layer+" may import only the standard library, not "+imp)
		}
	}
	return found
}

// TestViolationsCatchesBrokenRules checks the checker, so that a bug in it
// cannot make the layer test pass vacuously.
func TestViolationsCatchesBrokenRules(t *testing.T) {
	domainRule, _ := ruleFor("internal/domain/tickets")
	restRule, _ := ruleFor("internal/rest")
	infraRule, _ := ruleFor("internal/infra/postgres")

	tests := []struct {
		name    string
		rule    rule
		imports []string
		isTest  bool
		broken  bool
	}{
		{"domain on the standard library", domainRule, []string{"context", "errors"}, false, false},
		{"domain on a driver", domainRule, []string{"github.com/jackc/pgx/v5"}, false, true},
		{"domain on HTTP", domainRule, []string{"net/http"}, false, true},
		{"domain on an adapter", domainRule, []string{module + "/internal/infra/postgres"}, false, true},
		{"REST on the domain", restRule, []string{module + "/internal/domain"}, false, false},
		{"REST on an adapter", restRule, []string{module + "/internal/infra/postgres"}, false, true},
		{"REST on Prometheus", restRule, []string{"github.com/prometheus/client_golang/prometheus"}, false, true},
		{"adapter on Prometheus", infraRule, []string{"github.com/prometheus/client_golang/prometheus"}, false, false},
		{"adapter on the application", infraRule, []string{module + "/internal/app/tickets"}, false, true},
		{"adapter test on the test helpers", infraRule, []string{module + "/internal/testutil/pgtest", module + "/migrations"}, true, false},
		{"adapter code on the test helpers", infraRule, []string{module + "/internal/testutil/pgtest"}, false, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := violations(tt.rule, tt.imports, tt.isTest)
			if broken := len(got) > 0; broken != tt.broken {
				t.Errorf("violations() = %v, want broken = %v", got, tt.broken)
			}
		})
	}
}

// TestLayersRespectTheArchitecture checks every Go file of the module.
func TestLayersRespectTheArchitecture(t *testing.T) {
	checked := map[string]int{}
	err := filepath.WalkDir(moduleRoot, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			name := entry.Name()
			if path != moduleRoot && (strings.HasPrefix(name, ".") || slices.Contains([]string{"node_modules", "testdata", "web", "docs"}, name)) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") {
			return nil
		}
		rel, err := filepath.Rel(moduleRoot, filepath.Dir(path))
		if err != nil {
			return err
		}
		r, ok := ruleFor(filepath.ToSlash(rel))
		if !ok {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		imports := make([]string, 0, len(file.Imports))
		for _, spec := range file.Imports {
			imp, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			imports = append(imports, imp)
		}
		for _, v := range violations(r, imports, strings.HasSuffix(path, "_test.go")) {
			t.Errorf("%s: %s", filepath.ToSlash(path), v)
		}
		checked[r.layer]++
		return nil
	})
	if err != nil {
		t.Fatalf("walk the module: %v", err)
	}
	for _, layer := range []string{"internal/domain", "internal/rest", "internal/infra", "internal/config", "internal/logging"} {
		if checked[layer] == 0 {
			t.Errorf("no file checked in %s: the walk is broken", layer)
		}
	}
}
