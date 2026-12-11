package rest

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/santhosh-tekuri/jsonschema/v6"
)

// JSON bodies are validated here with the JSON Schema 2020-12 engine itself,
// not through the validation library's request filter. The filter formats a
// message, with the schema and the value in JSON, for every failure: a 1 MB
// array of wrong items then costs seconds of CPU. The engine's structured
// errors cost a fraction of that, and give the same fields and rules.

// Bounds on the shape of a JSON body, checked by a byte scan before the body
// is decoded. No operation needs more: every array of the contract has a
// maxItems. Without them, a 1 MB body of 450,000 wrong items costs a quarter
// of a second of CPU and 280 MB of allocations, since the schema engine
// reports every item; with them, a hostile body costs about what a valid
// one does.
const (
	// maxBodyDepth is the deepest nesting of arrays and objects.
	maxBodyDepth = 32
	// maxBodyValues is the most values (array items and object members,
	// counted at every level) in one body.
	maxBodyValues = 10000
)

// jsonMediaType is the one body media type the validation covers; the
// contract test refuses any other.
const jsonMediaType = "application/json"

// contractResource is the name the contract goes by inside the compiler, so
// that its schemas' $ref to #/components/... resolve within it.
const contractResource = "urn:escale:contract"

// bodySchemas compiles the JSON body schema of every operation of doc.
//
// doc is the loaded contract. It returns the compiled schemas by operation,
// keyed like the validator's operations ("PUT /v1/examples/{id}"), or an
// error when a schema does not compile.
func bodySchemas(doc *openapi3.T) (map[string]*jsonschema.Schema, error) {
	raw, err := json.Marshal(doc)
	if err != nil {
		return nil, fmt.Errorf("encode the API contract: %w", err)
	}
	resource, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("decode the API contract: %w", err)
	}
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	compiler.RegisterFormat(&jsonschema.Format{Name: "email", Validate: func(v any) error {
		if s, ok := v.(string); ok {
			return validateEmail(s)
		}
		return nil
	}})
	compiler.AssertFormat()
	if err := compiler.AddResource(contractResource, resource); err != nil {
		return nil, fmt.Errorf("load the API contract into the schema compiler: %w", err)
	}

	schemas := map[string]*jsonschema.Schema{}
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			if op.RequestBody == nil || op.RequestBody.Value.Content.Get(jsonMediaType) == nil {
				continue
			}
			location := "/paths/" + pointerToken(path) + "/" + strings.ToLower(method) + "/requestBody"
			if ref := op.RequestBody.Ref; ref != "" {
				location = strings.TrimPrefix(ref, "#")
			}
			location += "/content/" + pointerToken(jsonMediaType) + "/schema"
			schema, err := compiler.Compile(contractResource + "#" + location)
			if err != nil {
				return nil, fmt.Errorf("compile the body schema of %s %s: %w", method, path, err)
			}
			schemas[method+" "+path] = schema
		}
	}
	return schemas, nil
}

// pointerToken escapes s as one token of a JSON pointer (RFC 6901).
//
// s is a key, such as a path of the contract. It returns the token.
func pointerToken(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "~", "~0"), "/", "~1")
}

// checkJSONBody reads, decodes and validates the JSON body of r against
// schema, then puts the body back for the handler.
//
// r is the request, whose body is known to be present and JSON by its media
// type; schema is its operation's body schema. It returns the problem to
// answer, or nil when the body is valid.
func checkJSONBody(r *http.Request, schema *jsonschema.Schema) *Problem {
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			p := newProblem(http.StatusRequestEntityTooLarge, detailTooLarge)
			return &p
		}
		p := newProblem(http.StatusBadRequest, detailMalformed)
		return &p
	}
	r.Body = io.NopCloser(bytes.NewReader(raw))

	depth, values := jsonShape(raw)
	if depth > maxBodyDepth {
		return invalidFieldsProblem([]FieldError{{Field: bodyField, Reason: fmt.Sprintf("must not nest arrays and objects more than %d levels deep", maxBodyDepth)}})
	}
	if values > maxBodyValues {
		return invalidFieldsProblem([]FieldError{{Field: bodyField, Reason: fmt.Sprintf("must not hold more than %d values", maxBodyValues)}})
	}
	value, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		p := newProblem(http.StatusBadRequest, detailMalformed)
		return &p
	}
	err = schema.Validate(value)
	if err == nil {
		return nil
	}
	var failure *jsonschema.ValidationError
	if !errors.As(err, &failure) {
		// Validate returns only validation errors; anything else is a bug.
		p := newProblem(http.StatusInternalServerError, detailInternal)
		return &p
	}
	var fields fieldErrorList
	validationLeaves(failure, func(leaf *jsonschema.ValidationError) {
		for _, f := range leafFieldErrors(nil, leaf) {
			fields.add(f)
		}
	})
	return invalidFieldsProblem(fields.sorted())
}

// validationLeaves calls visit with each failure at the leaves of a
// validation error: a value and the one rule it breaks.
//
// failure is the error to walk; visit receives each failure.
func validationLeaves(failure *jsonschema.ValidationError, visit func(*jsonschema.ValidationError)) {
	if len(failure.Causes) == 0 {
		visit(failure)
		return
	}
	for _, cause := range failure.Causes {
		validationLeaves(cause, visit)
	}
}

// jsonShape measures a JSON text by scanning its bytes, so it is cheap on any
// input, skipping what strings hold.
//
// raw is the JSON text, valid or not. It returns the deepest nesting of
// arrays and objects, and an upper bound of the values in them: one more
// than the commas between values.
func jsonShape(raw []byte) (maxDepth, values int) {
	depth, commas := 0, 0
	inString, escaped := false, false
	for _, c := range raw {
		switch {
		case escaped:
			escaped = false
		case inString:
			switch c {
			case '\\':
				escaped = true
			case '"':
				inString = false
			}
		case c == '"':
			inString = true
		case c == '{' || c == '[':
			depth++
			maxDepth = max(maxDepth, depth)
		case c == '}' || c == ']':
			depth--
		case c == ',':
			commas++
		}
	}
	return maxDepth, commas + 1
}

// invalidFieldsProblem returns the 422 problem that lists fields: without
// repeats, by field then reason, and at most maxFieldErrors of them.
//
// fields are the invalid fields, at least one. It returns the problem.
func invalidFieldsProblem(fields []FieldError) *Problem {
	var list fieldErrorList
	for _, f := range fields {
		list.add(f)
	}
	kept := list.sorted()
	p := newProblem(http.StatusUnprocessableEntity, detailInvalid)
	p.Errors = &kept
	return &p
}
