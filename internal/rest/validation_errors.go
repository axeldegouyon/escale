package rest

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/santhosh-tekuri/jsonschema/v6"
	"github.com/santhosh-tekuri/jsonschema/v6/kind"
)

// The validation library's messages quote the values they refuse, which may
// be personal data or an attack payload. The field errors are therefore
// rebuilt here from its structured errors, with reasons that only state the
// rule, taken from the contract.

// maxFieldErrors caps the field errors of one response, so that a body full
// of invalid items cannot make the answer grow with it.
const maxFieldErrors = 20

// bodyField names the request body as a whole in a field error.
const bodyField = "body"

// unnamedField replaces, in a field path, a name the client chose that is
// not a plain identifier, so that the answer never echoes arbitrary input.
const unnamedField = "*"

// maxPlainNameLength is the length of the longest name echoed back.
const maxPlainNameLength = 64

// fieldErrors converts the error of the validation library into field errors.
//
// err is the error ValidateRequest returned. It returns the field errors, and
// malformed set when the request could not even be decoded, such as a body
// that is not JSON: that is a 400, not a list of fields.
func fieldErrors(err error) (fields []FieldError, malformed bool) {
	multi, ok := err.(openapi3.MultiError) //nolint:errorlint // its As method matches any element
	if !ok {
		multi = openapi3.MultiError{err}
	}
	for _, e := range multi {
		var request *openapi3filter.RequestError
		if !errors.As(e, &request) {
			return nil, true
		}
		more, ok := requestFieldErrors(request)
		if !ok {
			return nil, true
		}
		fields = append(fields, more...)
	}
	return fields, false
}

// requestFieldErrors converts the error about one parameter.
//
// request is the error. It returns the field errors, and false when the error
// is not about a parameter.
func requestFieldErrors(request *openapi3filter.RequestError) ([]FieldError, bool) {
	if request.Parameter == nil {
		return nil, false
	}
	base := []string{request.Parameter.Name}
	if errors.Is(request.Err, openapi3filter.ErrInvalidRequired) || errors.Is(request.Err, openapi3filter.ErrInvalidEmptyValue) {
		return []FieldError{{Field: fieldPath(base), Reason: "is required"}}, true
	}
	var fields []FieldError
	schemaLeaves(request.Err, func(leaf *jsonschema.ValidationError) {
		fields = append(fields, leafFieldErrors(base, leaf)...)
	})
	if fields != nil {
		return fields, true
	}
	if request.Parameter.Schema != nil {
		// A parameter that does not even parse, such as limit=abc.
		return []FieldError{{Field: fieldPath(base), Reason: typeReason(request.Parameter.Schema.Value.Type.Slice())}}, true
	}
	return nil, false
}

// schemaLeaves calls visit with each failure at the leaves of a schema
// validation error: a value and the one rule it breaks.
//
// err is the error to walk; visit receives each failure.
func schemaLeaves(err error, visit func(*jsonschema.ValidationError)) {
	if multi, ok := err.(openapi3.MultiError); ok { //nolint:errorlint // its As method matches any element
		for _, e := range multi {
			schemaLeaves(e, visit)
		}
		return
	}
	if schemaErr, ok := err.(*openapi3.SchemaError); ok { //nolint:errorlint // the walk visits each wrapper itself
		if schemaErr.Origin != nil {
			// A schema error with an origin only groups the errors below it.
			schemaLeaves(schemaErr.Origin, visit)
			return
		}
		var leaf *jsonschema.ValidationError
		if errors.As(schemaErr, &leaf) {
			for len(leaf.Causes) == 1 {
				leaf = leaf.Causes[0]
			}
			visit(leaf)
		}
		return
	}
	if inner := errors.Unwrap(err); inner != nil {
		schemaLeaves(inner, visit)
	}
}

// leafFieldErrors converts one failure into field errors.
//
// base is the path of the parameter, nil for the body; leaf is the failure.
// It returns one field error, or one per property a required or
// additionalProperties rule names.
func leafFieldErrors(base []string, leaf *jsonschema.ValidationError) []FieldError {
	path := leaf.InstanceLocation
	if base != nil {
		path = append(slices.Clone(base), path...)
	}
	switch k := leaf.ErrorKind.(type) {
	case *kind.Required:
		return propertyErrors(path, k.Missing, "is required")
	case *kind.AdditionalProperties:
		return propertyErrors(path, k.Properties, "is not allowed")
	}
	return []FieldError{{Field: fieldPath(path), Reason: ruleReason(leaf.ErrorKind)}}
}

// propertyErrors returns one field error per property of an object.
//
// path is the object's path; names its properties concerned; reason the rule.
func propertyErrors(path, names []string, reason string) []FieldError {
	fields := make([]FieldError, 0, len(names))
	for _, name := range names {
		fields = append(fields, FieldError{Field: fieldPath(append(append([]string{}, path...), name)), Reason: reason})
	}
	return fields
}

// ruleReason states the rule a value breaks, in words a client can show.
// It never quotes the value: only what the contract says.
//
// k is the failure's kind. It returns the reason.
func ruleReason(k jsonschema.ErrorKind) string {
	switch k := k.(type) {
	case *kind.Type:
		return typeReason(k.Want)
	case *kind.MinLength:
		return "must be at least " + count(k.Want, "character")
	case *kind.MaxLength:
		return "must be at most " + count(k.Want, "character")
	case *kind.Pattern:
		return "must match the pattern " + k.Want
	case *kind.Format:
		return "must be a valid " + k.Want
	case *kind.Enum:
		return "must be one of " + jsonList(k.Want)
	case *kind.Const:
		return "must be " + jsonList([]any{k.Want})
	case *kind.Minimum:
		return "must be at least " + k.Want.RatString()
	case *kind.Maximum:
		return "must be at most " + k.Want.RatString()
	case *kind.ExclusiveMinimum:
		return "must be greater than " + k.Want.RatString()
	case *kind.ExclusiveMaximum:
		return "must be less than " + k.Want.RatString()
	case *kind.MultipleOf:
		return "must be a multiple of " + k.Want.RatString()
	case *kind.MinItems:
		return "must have at least " + count(k.Want, "item")
	case *kind.MaxItems:
		return "must have at most " + count(k.Want, "item")
	case *kind.UniqueItems:
		return "must not repeat an item"
	case *kind.MinProperties:
		return "must have at least " + count(k.Want, "property")
	case *kind.MaxProperties:
		return "must have at most " + count(k.Want, "property")
	case *kind.FalseSchema:
		return "is not allowed"
	}
	return "is invalid"
}

// count writes n things, such as "1 item" or "3 items".
//
// n is the number; noun the singular word, made plural by its English rule
// for the nouns used here. It returns the phrase.
func count(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	if plural, ok := strings.CutSuffix(noun, "y"); ok {
		return fmt.Sprintf("%d %sies", n, plural)
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

// typeReason states the JSON types a value must have.
//
// types are JSON Schema type names, such as "integer". It returns a reason
// such as "must be an integer or null".
func typeReason(types []string) string {
	if len(types) == 0 {
		return "is invalid"
	}
	words := make([]string, 0, len(types))
	for _, t := range types {
		article := "a "
		if strings.ContainsRune("aeiou", rune(t[0])) {
			article = "an "
		}
		if t == "null" {
			article = ""
		}
		words = append(words, article+t)
	}
	return "must be " + strings.Join(words, " or ")
}

// jsonList writes values from the contract as JSON, separated by commas.
//
// values are the values to write. It returns them as text.
func jsonList(values []any) string {
	words := make([]string, 0, len(values))
	for _, v := range values {
		b, err := json.Marshal(v)
		if err != nil {
			b = []byte("?")
		}
		words = append(words, string(b))
	}
	return strings.Join(words, ", ")
}

// fieldPath writes a path as a field name: the levels separated by dots,
// array items by their index, such as items.2.name; "body" for the body as a
// whole. A level that is not a plain name becomes "*".
//
// path is the list of levels. It returns the field name.
func fieldPath(path []string) string {
	if len(path) == 0 {
		return bodyField
	}
	levels := make([]string, 0, len(path))
	for _, level := range path {
		levels = append(levels, clientName(level))
	}
	return strings.Join(levels, ".")
}

// clientName returns name when it is a plain identifier, and "*" otherwise,
// so that a name the client chose is never echoed when it could carry markup
// or be very long.
//
// name is a field or parameter name as sent. It returns the name to show.
func clientName(name string) string {
	if name == "" || len(name) > maxPlainNameLength {
		return unnamedField
	}
	for _, c := range []byte(name) {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '_', c == '-':
		default:
			return unnamedField
		}
	}
	return name
}

// fieldErrorList keeps, of the field errors added, the first maxFieldErrors
// by field then reason, without repeats. The same request always gets the
// same answer, though the schema engine reports failures in no fixed order,
// and a body with thousands of failures costs one comparison per failure.
type fieldErrorList struct {
	kept []FieldError
	// last is the index of the greatest kept error, once the list is full.
	last int
}

// add offers f to the list.
func (l *fieldErrorList) add(f FieldError) {
	if len(l.kept) == maxFieldErrors && compareFieldErrors(f, l.kept[l.last]) >= 0 {
		return
	}
	if slices.Contains(l.kept, f) {
		return
	}
	if len(l.kept) < maxFieldErrors {
		l.kept = append(l.kept, f)
		if len(l.kept) < maxFieldErrors {
			return
		}
	} else {
		l.kept[l.last] = f
	}
	for i := range l.kept {
		if compareFieldErrors(l.kept[i], l.kept[l.last]) > 0 {
			l.last = i
		}
	}
}

// sorted returns the kept field errors, by field then reason.
func (l *fieldErrorList) sorted() []FieldError {
	slices.SortFunc(l.kept, compareFieldErrors)
	return l.kept
}

// compareFieldErrors orders field errors by field, then reason.
//
// a and b are the errors. It returns a negative number when a comes first,
// a positive one when b does, and 0 when they are equal.
func compareFieldErrors(a, b FieldError) int {
	if c := strings.Compare(a.Field, b.Field); c != 0 {
		return c
	}
	return strings.Compare(a.Reason, b.Reason)
}
