package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// Error categories shared by every module. Services wrap them with context,
// for example fmt.Errorf("ticket %s: %w", id, domain.ErrNotFound); the edges
// (HTTP handlers, jobs) classify an error with errors.Is and never show the
// wrapped message to clients, since it may hold internal details.
var (
	// ErrNotFound reports a resource that does not exist or that the actor may not see.
	ErrNotFound = errors.New("not found")
	// ErrConflict reports a request that conflicts with the current state, such as a refused status transition.
	ErrConflict = errors.New("conflict")
	// ErrUnauthenticated reports a missing, invalid or expired credential.
	ErrUnauthenticated = errors.New("unauthenticated")
	// ErrForbidden reports an authenticated actor without the permission the operation needs.
	ErrForbidden = errors.New("forbidden")
	// ErrUnavailable reports a dependency that is temporarily unreachable; the operation may be retried.
	ErrUnavailable = errors.New("unavailable")
	// ErrTooManyRequests reports an operation refused for now because it was
	// tried too often; a *RetryAfterError says when to try again.
	ErrTooManyRequests = errors.New("too many requests")
)

// RetryAfterError reports an operation refused for now, such as a sign-in
// to an account that must wait after failed attempts, and when it may be
// tried again. It is an ErrTooManyRequests.
type RetryAfterError struct {
	// Wait is how long to wait before trying again.
	Wait time.Duration
}

// Error says how long to wait.
func (e *RetryAfterError) Error() string {
	return fmt.Sprintf("too many requests: retry in %s", e.Wait)
}

// Unwrap returns ErrTooManyRequests, so errors.Is recognizes the category.
func (e *RetryAfterError) Unwrap() error {
	return ErrTooManyRequests
}

// FieldError describes one invalid input field in terms a client can show.
type FieldError struct {
	// Field is the name of the field as the client sent it, such as "description".
	Field string
	// Reason explains the rule the value breaks, such as "must be at most 10000 characters".
	// It never quotes the value.
	Reason string
}

// ValidationError reports input that breaks one or more rules. Each invalid
// field is named, so a client can point at it.
type ValidationError struct {
	// Fields lists the invalid fields, at least one.
	Fields []FieldError
}

// Error lists the invalid fields and their reasons.
func (e *ValidationError) Error() string {
	parts := make([]string, 0, len(e.Fields))
	for _, f := range e.Fields {
		parts = append(parts, f.Field+": "+f.Reason)
	}
	return "invalid input: " + strings.Join(parts, "; ")
}
