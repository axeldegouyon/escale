package domain

import (
	"errors"
	"fmt"
	"testing"
)

func TestValidationErrorListsEveryField(t *testing.T) {
	err := &ValidationError{Fields: []FieldError{
		{Field: "subject", Reason: "is required"},
		{Field: "description", Reason: "must be at most 10000 characters"},
	}}

	want := "invalid input: subject: is required; description: must be at most 10000 characters"
	if got := err.Error(); got != want {
		t.Errorf("Error() = %q, want %q", got, want)
	}
}

func TestWrappedCategoriesStayRecognizable(t *testing.T) {
	err := fmt.Errorf("ticket ESC-1042: %w", ErrNotFound)

	if !errors.Is(err, ErrNotFound) {
		t.Fatal("errors.Is(wrapped, ErrNotFound) = false")
	}
	if errors.Is(err, ErrConflict) {
		t.Fatal("errors.Is(wrapped not-found, ErrConflict) = true")
	}

	var validation *ValidationError
	wrapped := fmt.Errorf("create ticket: %w", &ValidationError{Fields: []FieldError{{Field: "subject", Reason: "is required"}}})
	if !errors.As(wrapped, &validation) || validation.Fields[0].Field != "subject" {
		t.Fatalf("errors.As(wrapped, *ValidationError) did not recover the fields: %v", wrapped)
	}
}
