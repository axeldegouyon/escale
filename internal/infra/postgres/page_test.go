package postgres

import (
	"encoding/base64"
	"errors"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

// rowKey is the sort key of the test rows: newest first, the ID breaking ties.
type rowKey struct {
	CreatedAt time.Time `json:"created_at"`
	ID        int64     `json:"id"`
}

func TestCursorRoundTrips(t *testing.T) {
	key := rowKey{CreatedAt: time.Date(2026, 12, 10, 17, 56, 26, 283123000, time.UTC), ID: 42}

	cursor, err := encodeCursor(key)
	if err != nil {
		t.Fatalf("encodeCursor() error = %v", err)
	}
	var got rowKey
	if err := decodeCursor(cursor, &got); err != nil {
		t.Fatalf("decodeCursor() error = %v", err)
	}

	if !got.CreatedAt.Equal(key.CreatedAt) || got.ID != key.ID {
		t.Errorf("decoded key = %+v, want %+v", got, key)
	}
	if len(cursor) > domain.MaxCursorLength {
		t.Errorf("cursor has %d characters, over the %d accepted", len(cursor), domain.MaxCursorLength)
	}
}

func TestDecodeCursorRefusesForgedCursors(t *testing.T) {
	encode := func(s string) domain.Cursor {
		return domain.Cursor(base64.RawURLEncoding.EncodeToString([]byte(s)))
	}
	tests := []struct {
		name   string
		cursor domain.Cursor
	}{
		{"not base64", "not a cursor!"},
		{"not JSON", encode("hello")},
		{"unknown field", encode(`{"created_at":"2026-12-10T00:00:00Z","id":1,"admin":true}`)},
		{"missing field", encode(`{"id":1}`)},
		{"wrong type", encode(`{"created_at":"2026-12-10T00:00:00Z","id":"1"}`)},
		{"trailing data", encode(`{"created_at":"2026-12-10T00:00:00Z","id":1}{}`)},
		{"padded base64", domain.Cursor(base64.URLEncoding.EncodeToString([]byte(`{"created_at":"2026-12-10T00:00:00Z","id":1}`)))},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var key rowKey
			err := decodeCursor(tt.cursor, &key)

			var validation *domain.ValidationError
			if !errors.As(err, &validation) || validation.Fields[0].Field != "cursor" {
				t.Errorf("decodeCursor() error = %v, want a validation error on the cursor", err)
			}
		})
	}
}

func TestPageOfTellsWhetherMoreRowsFollow(t *testing.T) {
	keyOf := func(id int64) any { return rowKey{ID: id} }

	full, err := pageOf([]int64{1, 2, 3, 4}, 3, keyOf)
	if err != nil {
		t.Fatalf("pageOf() error = %v", err)
	}
	last, err := pageOf([]int64{5, 6}, 3, keyOf)
	if err != nil {
		t.Fatalf("pageOf() error = %v", err)
	}

	if len(full.Items) != 3 || full.Next == "" {
		t.Errorf("page = %+v, want 3 items and a next cursor", full)
	}
	var key rowKey
	if err := decodeCursor(full.Next, &key); err != nil || key.ID != 3 {
		t.Errorf("next cursor holds %+v (%v), want the key of the page's last row, 3", key, err)
	}
	if len(last.Items) != 2 || last.Next != "" {
		t.Errorf("page = %+v, want 2 items and no next cursor", last)
	}
}
