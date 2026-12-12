package rest

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"mime"
	"net/http"
	"net/mail"
	"slices"
	"sync"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers"
	"github.com/santhosh-tekuri/jsonschema/v6"
)

// detailUnsupportedMediaType answers a body whose media type the operation
// does not accept.
const detailUnsupportedMediaType = "The request body's media type is not accepted by this operation."

// validatedFormats are the string formats the server checks, in parameters
// and bodies alike. A request field of another format would pass unchecked,
// so the contract test refuses one.
var validatedFormats = []string{"date", "date-time", "email", "uuid"}

// defineFormats registers, once, the formats the validation library lacks
// for parameters; bodySchemas registers them for bodies.
var defineFormats = sync.OnceFunc(func() {
	openapi3.DefineStringFormatValidator("email", openapi3.NewCallbackValidator(validateEmail))
	openapi3.DefineStringFormatValidator("uuid", openapi3.NewRegexpFormatValidator(openapi3.FormatOfStringForUUIDOfRFC9562))
})

// errNotAnEmail is the error of a string that is not a plain email address.
var errNotAnEmail = errors.New("not an email address")

// validateEmail accepts a plain address such as ana@example.com, and refuses
// a display name, comments or anything else around it.
//
// s is the value to check. It returns errNotAnEmail when s is not one.
func validateEmail(s string) error {
	address, err := mail.ParseAddress(s)
	if err != nil || address.Name != "" || address.Address != s {
		return errNotAnEmail
	}
	return nil
}

// requestValidator checks every request against the operation the contract
// declares for its route, before a handler runs: parameters, body media type
// and body, by allow-list. It is the server-side validation of US-05. The
// validation library checks the parameters; validation_body.go checks JSON
// bodies.
type requestValidator struct {
	operations map[string]*operation
	logger     *slog.Logger
	options    *openapi3filter.Options
}

// operation is what the validator knows of one route of the contract.
type operation struct {
	route *routers.Route
	// queryParams are the names of the declared query parameters.
	queryParams map[string]bool
	// pathParams are the names of the declared path parameters.
	pathParams []string
	// hasParams is set when the operation declares any parameter.
	hasParams bool
	// mediaTypes are the accepted body media types; nil when the operation
	// takes no body.
	mediaTypes map[string]bool
	// bodyRequired is set when the operation needs a body.
	bodyRequired bool
	// bodySchema validates a JSON body; nil when the operation takes none.
	bodySchema *jsonschema.Schema
}

// newRequestValidator loads a contract and prepares the validation of each
// of its operations.
//
// contract is an OpenAPI 3.1 document in YAML or JSON. logger receives the
// refusals at debug level. It returns the validator, or an error when the
// contract cannot be loaded or is not a valid OpenAPI document.
func newRequestValidator(contract []byte, logger *slog.Logger) (*requestValidator, error) {
	defineFormats()
	doc, err := loadContract(contract)
	if err != nil {
		return nil, err
	}
	schemas, err := bodySchemas(doc)
	if err != nil {
		return nil, err
	}
	v := &requestValidator{
		operations: map[string]*operation{},
		logger:     logger,
		options: &openapi3filter.Options{
			MultiError: true,
			// Bodies are checked by checkJSONBody, which costs far less on a
			// body full of errors.
			ExcludeRequestBody: true,
			// The request reaches the handler exactly as the client sent it;
			// defaults are the handlers' business.
			SkipSettingDefaults: true,
			// Authentication is the middleware's job; the validator checks
			// the shape of requests only.
			AuthenticationFunc:      openapi3filter.NoopAuthenticationFunc,
			SchemaValidationOptions: []openapi3.SchemaValidationOption{openapi3.WithJSONSchema2020Cache(&openapi3.JSONSchema2020Cache{})},
		},
	}
	for path, item := range doc.Paths.Map() {
		for method, op := range item.Operations() {
			key := method + " " + path
			v.operations[key] = newOperation(doc, path, item, method, op)
			v.operations[key].bodySchema = schemas[key]
		}
	}
	return v, nil
}

// loadContract parses and checks an OpenAPI document.
//
// contract is the document in YAML or JSON. It returns the document, or an
// error when it does not parse or breaks the OpenAPI rules.
func loadContract(contract []byte) (*openapi3.T, error) {
	loader := openapi3.NewLoader()
	doc, err := loader.LoadFromData(contract)
	if err != nil {
		return nil, fmt.Errorf("load the API contract: %w", err)
	}
	if err := doc.Validate(context.Background()); err != nil {
		return nil, fmt.Errorf("check the API contract: %w", err)
	}
	return doc, nil
}

// newOperation gathers what the validator needs to know of one operation.
//
// doc is the contract; path, item, method and op locate the operation in it.
// It returns the operation.
func newOperation(doc *openapi3.T, path string, item *openapi3.PathItem, method string, op *openapi3.Operation) *operation {
	o := &operation{
		route:       &routers.Route{Spec: doc, Path: path, PathItem: item, Method: method, Operation: op},
		queryParams: map[string]bool{},
	}
	for _, params := range []openapi3.Parameters{item.Parameters, op.Parameters} {
		for _, ref := range params {
			o.hasParams = true
			switch p := ref.Value; p.In {
			case openapi3.ParameterInQuery:
				o.queryParams[p.Name] = true
			case openapi3.ParameterInPath:
				o.pathParams = append(o.pathParams, p.Name)
			}
		}
	}
	if op.RequestBody != nil {
		o.mediaTypes = map[string]bool{}
		o.bodyRequired = op.RequestBody.Value.Required
		for mediaType := range op.RequestBody.Value.Content {
			o.mediaTypes[mediaType] = true
		}
	}
	return o
}

// wrap returns next behind the validation of the operation of pattern.
//
// pattern is a route pattern of the mux, such as "GET /v1/tickets/{id}";
// next serves the route. It returns the validating handler, or an error when
// the contract has no operation for pattern.
func (v *requestValidator) wrap(pattern string, next http.Handler) (http.Handler, error) {
	op, ok := v.operations[pattern]
	if !ok {
		return nil, fmt.Errorf("route %q has no operation in the API contract", pattern)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if p := v.check(r, op); p != nil {
			v.logRefusal(r, p)
			writeProblem(w, *p)
			return
		}
		next.ServeHTTP(w, r)
	}), nil
}

// security returns the security requirement the contract declares for the
// operation of pattern, nil when it declares none or has no such operation.
func (v *requestValidator) security(pattern string) *openapi3.SecurityRequirements {
	op, ok := v.operations[pattern]
	if !ok {
		return nil
	}
	return op.route.Operation.Security
}

// check validates r against op.
//
// r is the request, already matched to op's route. It returns the problem to
// answer, or nil when r is valid.
func (v *requestValidator) check(r *http.Request, op *operation) *Problem {
	body := hasBody(r)
	if p := checkBodyPresence(r, op, body); p != nil {
		return p
	}
	fields := unknownQueryParams(r, op)
	if op.hasParams {
		more, p := v.checkParams(r, op)
		if p != nil {
			return p
		}
		fields = append(fields, more...)
	}
	if body && op.bodySchema != nil {
		if p := checkJSONBody(r, op.bodySchema); p != nil {
			if p.Status != http.StatusUnprocessableEntity {
				return p
			}
			// One answer lists the invalid parameters and body fields alike.
			fields = append(fields, *p.Errors...)
		}
	}
	if len(fields) == 0 {
		return nil
	}
	return invalidFieldsProblem(fields)
}

// checkParams validates the declared parameters of r with the validation
// library.
//
// r is the request; op its operation, which declares parameters. It returns
// the invalid parameters, or a 400 problem when one cannot be read at all.
func (v *requestValidator) checkParams(r *http.Request, op *operation) ([]FieldError, *Problem) {
	pathParams := make(map[string]string, len(op.pathParams))
	for _, name := range op.pathParams {
		pathParams[name] = r.PathValue(name)
	}
	err := openapi3filter.ValidateRequest(r.Context(), &openapi3filter.RequestValidationInput{
		Request:    r,
		PathParams: pathParams,
		Route:      op.route,
		Options:    v.options,
	})
	if err == nil {
		return nil, nil
	}
	fields, malformed := fieldErrors(err)
	if malformed {
		p := newProblem(http.StatusBadRequest, detailMalformed)
		return nil, &p
	}
	return fields, nil
}

// checkBodyPresence refuses a body on an operation that takes none, a
// missing body that the operation requires, and a body of a media type the
// operation does not accept.
//
// r is the request; op its operation; hasBody whether r carries a body. It
// returns the problem to answer, or nil when the body may go on to
// validation.
func checkBodyPresence(r *http.Request, op *operation, hasBody bool) *Problem {
	switch {
	case op.mediaTypes == nil && hasBody:
		return invalidFieldsProblem([]FieldError{{Field: bodyField, Reason: "is not accepted by this operation"}})
	case !hasBody && op.bodyRequired:
		return invalidFieldsProblem([]FieldError{{Field: bodyField, Reason: "is required"}})
	case !hasBody || op.mediaTypes == nil:
		return nil
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || !op.mediaTypes[mediaType] {
		p := newProblem(http.StatusUnsupportedMediaType, detailUnsupportedMediaType)
		return &p
	}
	return nil
}

// hasBody reports whether r carries a body. A body of unknown length, sent
// in chunks, is probed by reading its first byte, which is then put back.
//
// r is the request; its Body may be replaced.
func hasBody(r *http.Request) bool {
	switch {
	case r.Body == nil || r.Body == http.NoBody || r.ContentLength == 0:
		return false
	case r.ContentLength > 0:
		return true
	}
	var first [1]byte
	if n, _ := io.ReadFull(r.Body, first[:]); n == 0 {
		// An empty body, or one that fails at its first byte: either way
		// there is nothing to validate.
		return false
	}
	r.Body = struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader(first[:]), r.Body), r.Body}
	return true
}

// unknownQueryParams lists the query parameters r sends that op does not
// declare: the allow-list covers parameter names, not only their values.
//
// r is the request; op its operation. It returns one field error per unknown
// name, sorted.
func unknownQueryParams(r *http.Request, op *operation) []FieldError {
	if r.URL.RawQuery == "" {
		return nil
	}
	var fields []FieldError
	for _, name := range slices.Sorted(maps.Keys(r.URL.Query())) {
		if !op.queryParams[name] {
			fields = append(fields, FieldError{Field: clientName(name), Reason: "is not a parameter of this operation"})
		}
	}
	return fields
}

// logRefusal records a refused request at debug level, with the invalid
// field names and never their values.
//
// r is the refused request; p the problem answered.
func (v *requestValidator) logRefusal(r *http.Request, p *Problem) {
	attrs := []any{"status", p.Status}
	if p.Errors != nil {
		names := make([]string, 0, len(*p.Errors))
		for _, f := range *p.Errors {
			names = append(names, f.Field)
		}
		attrs = append(attrs, "fields", names)
	}
	v.logger.DebugContext(r.Context(), "request refused by validation", attrs...)
}
