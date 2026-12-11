package postgres

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"

	"github.com/axeldegouyon/escale/internal/domain"
)

// Lists use keyset pagination: a page starts after the sort key of the last
// row of the previous page, such as WHERE (created_at, id) < ($1, $2), rather
// than at an OFFSET. Pages stay correct while rows are added, and a deep page
// costs no more than the first one. The cursor carries that sort key.

// invalidCursor is the error of a cursor that no repository of this list made.
var invalidCursor = &domain.ValidationError{Fields: []domain.FieldError{
	{Field: "cursor", Reason: "must be a cursor returned by this list"},
}}

// encodeCursor returns the cursor of a position in a list.
//
// key is the sort key of the last row of a page, a struct with JSON tags. It
// returns key in JSON, then base64url, so that clients see an opaque string,
// or the encoding error.
func encodeCursor(key any) (domain.Cursor, error) {
	raw, err := json.Marshal(key)
	if err != nil {
		return "", fmt.Errorf("encode cursor: %w", err)
	}
	return domain.Cursor(base64.RawURLEncoding.EncodeToString(raw)), nil
}

// decodeCursor reads the position a cursor holds.
//
// cursor is the cursor a client sent; key points to the sort key struct to
// fill, of the type encodeCursor was given. It returns a *domain.ValidationError
// on the cursor field when the cursor is not one encodeCursor made for this
// type: a client may send anything, so a cursor is checked like any input.
func decodeCursor(cursor domain.Cursor, key any) error {
	raw, err := base64.RawURLEncoding.DecodeString(string(cursor))
	if err != nil {
		return invalidCursor
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(key); err != nil {
		return invalidCursor
	}
	// Encoding the key again must give the same cursor: this refuses a
	// missing field, trailing data and any other cursor this code did not make.
	if again, err := encodeCursor(key); err != nil || again != cursor {
		return invalidCursor
	}
	return nil
}

// pageOf builds a page from the rows of a query that read one row more than
// the limit: that extra row only tells that a next page exists.
//
// rows are the rows read, in the list's order, at most limit+1. limit is the
// page's limit. keyOf returns the sort key of a row. It returns the page, with
// the cursor of its last row as Next when more rows follow, or the error of
// encoding that cursor.
func pageOf[T any](rows []T, limit int, keyOf func(T) any) (domain.Page[T], error) {
	if len(rows) <= limit {
		return domain.Page[T]{Items: rows}, nil
	}
	items := rows[:limit]
	next, err := encodeCursor(keyOf(items[len(items)-1]))
	if err != nil {
		return domain.Page[T]{}, err
	}
	return domain.Page[T]{Items: items, Next: next}, nil
}
