package domain

import (
	"errors"
	"strings"
	"testing"
)

func TestNewPageRequestAppliesTheDefaultLimit(t *testing.T) {
	page, err := NewPageRequest("", nil)

	if err != nil {
		t.Fatalf("NewPageRequest() error = %v", err)
	}
	if page.Limit != DefaultPageLimit || page.Cursor != "" {
		t.Errorf("page = %+v, want the first page of %d items", page, DefaultPageLimit)
	}
}

func TestNewPageRequestKeepsAValidRequest(t *testing.T) {
	limit := MaxPageLimit

	page, err := NewPageRequest("abc", &limit)

	if err != nil {
		t.Fatalf("NewPageRequest() error = %v", err)
	}
	if page.Limit != MaxPageLimit || page.Cursor != "abc" {
		t.Errorf("page = %+v, want cursor abc and limit %d", page, MaxPageLimit)
	}
}

func TestNewPageRequestRefusesOutOfBoundsValues(t *testing.T) {
	tests := []struct {
		name   string
		cursor string
		limit  int
		fields []string
	}{
		{"zero limit", "", 0, []string{"limit"}},
		{"negative limit", "", -1, []string{"limit"}},
		{"limit over the maximum", "", MaxPageLimit + 1, []string{"limit"}},
		{"cursor too long", strings.Repeat("a", MaxCursorLength+1), 10, []string{"cursor"}},
		{"both", strings.Repeat("a", MaxCursorLength+1), 0, []string{"cursor", "limit"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := NewPageRequest(tt.cursor, &tt.limit)

			var validation *ValidationError
			if !errors.As(err, &validation) {
				t.Fatalf("NewPageRequest() error = %v, want a *ValidationError", err)
			}
			var fields []string
			for _, f := range validation.Fields {
				fields = append(fields, f.Field)
			}
			if strings.Join(fields, ",") != strings.Join(tt.fields, ",") {
				t.Errorf("invalid fields = %v, want %v", fields, tt.fields)
			}
		})
	}
}
