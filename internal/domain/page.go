package domain

import "fmt"

// Bounds of a page of a list. api/openapi.yaml states the same values for
// the cursor and limit parameters, and a test keeps the two in step.
const (
	// DefaultPageLimit is the number of items of a page when the client sets none.
	DefaultPageLimit = 25
	// MaxPageLimit is the largest page a client may ask for.
	MaxPageLimit = 100
	// MaxCursorLength is the length of the longest cursor accepted.
	MaxCursorLength = 512
)

// Cursor is an opaque position in a list: the page that a request with this
// cursor returns starts after it. A repository makes it and only that
// repository reads it; clients pass it back unchanged. The empty cursor is
// the start of the list.
type Cursor string

// PageRequest asks for one page of a list.
type PageRequest struct {
	// Cursor is where the page starts; empty for the first page.
	Cursor Cursor
	// Limit is the most items the page holds, from 1 to MaxPageLimit.
	Limit int
}

// Page is one page of a list, in the list's order.
type Page[T any] struct {
	// Items are the items of the page, at most the limit requested.
	Items []T
	// Next is the cursor of the following page; empty on the last page.
	Next Cursor
}

// NewPageRequest checks the page a client asked for. The HTTP layer already
// checks the same bounds against the spec; checking them here as well keeps
// every other caller, such as a job, inside them.
//
// cursor is the cursor the client sent, empty for the first page. limit is
// the page size the client asked for, nil for DefaultPageLimit. It returns
// the page request, or a *ValidationError naming the cursor or limit field.
func NewPageRequest(cursor string, limit *int) (PageRequest, error) {
	page := PageRequest{Cursor: Cursor(cursor), Limit: DefaultPageLimit}
	var fields []FieldError
	if len(cursor) > MaxCursorLength {
		fields = append(fields, FieldError{Field: "cursor", Reason: fmt.Sprintf("must be at most %d characters", MaxCursorLength)})
	}
	if limit != nil {
		if *limit < 1 || *limit > MaxPageLimit {
			fields = append(fields, FieldError{Field: "limit", Reason: fmt.Sprintf("must be from 1 to %d", MaxPageLimit)})
		}
		page.Limit = *limit
	}
	if fields != nil {
		return PageRequest{}, &ValidationError{Fields: fields}
	}
	return page, nil
}
