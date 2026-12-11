package domain

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestNewJobValidateAcceptsAValidJob(t *testing.T) {
	tests := []struct {
		name string
		job  NewJob
	}{
		{"kind only", NewJob{Kind: "retention"}},
		{"dotted kind with an ID payload", NewJob{Kind: "email.ticket_replied", Payload: json.RawMessage(`{"ticket_id":"0193c0de-0000-7000-8000-000000000001"}`)}},
		{"payload with spaces around", NewJob{Kind: "webhook.deliver", Payload: json.RawMessage(" {} \n")}},
		{"longest kind", NewJob{Kind: JobKind("k" + strings.Repeat("a", MaxJobKindLength-1))}},
		{"largest payload", NewJob{Kind: "a", Payload: json.RawMessage(`{"x":"` + strings.Repeat("a", MaxJobPayloadBytes-8) + `"}`)}},
		{"longest dedupe key", NewJob{Kind: "a", DedupeKey: strings.Repeat("k", MaxJobDedupeKeyLength)}},
		{"most attempts", NewJob{Kind: "a", MaxAttempts: MaxJobAttempts}},
		{"one attempt", NewJob{Kind: "a", MaxAttempts: 1}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := tt.job.Validate(); err != nil {
				t.Errorf("Validate() = %v, want nil", err)
			}
		})
	}
}

func TestNewJobValidateRefusesABrokenBound(t *testing.T) {
	tests := []struct {
		name string
		job  NewJob
	}{
		{"empty kind", NewJob{}},
		{"uppercase kind", NewJob{Kind: "Email"}},
		{"kind with a space", NewJob{Kind: "email sent"}},
		{"kind starting with a digit", NewJob{Kind: "1email"}},
		{"kind with an empty word", NewJob{Kind: "email..sent"}},
		{"kind ending with a dot", NewJob{Kind: "email."}},
		{"kind too long", NewJob{Kind: JobKind("k" + strings.Repeat("a", MaxJobKindLength))}},
		{"payload too large", NewJob{Kind: "a", Payload: json.RawMessage(`{"x":"` + strings.Repeat("a", MaxJobPayloadBytes) + `"}`)}},
		{"payload not JSON", NewJob{Kind: "a", Payload: json.RawMessage(`{"x":`)}},
		{"payload an array", NewJob{Kind: "a", Payload: json.RawMessage(`["x"]`)}},
		{"payload a string", NewJob{Kind: "a", Payload: json.RawMessage(`"x"`)}},
		{"payload empty", NewJob{Kind: "a", Payload: json.RawMessage{}}},
		{"dedupe key too long", NewJob{Kind: "a", DedupeKey: strings.Repeat("k", MaxJobDedupeKeyLength+1)}},
		{"payload with invalid UTF-8", NewJob{Kind: "a", Payload: json.RawMessage("{\"x\":\"\xff\"}")}},
		{"payload with a NUL escape", NewJob{Kind: "a", Payload: json.RawMessage(`{"x":"a\u0000b"}`)}},
		{"dedupe key with invalid UTF-8", NewJob{Kind: "a", DedupeKey: "ticket-\xff"}},
		{"dedupe key with NUL", NewJob{Kind: "a", DedupeKey: "ticket\x00"}},
		{"negative attempts", NewJob{Kind: "a", MaxAttempts: -1}},
		{"too many attempts", NewJob{Kind: "a", MaxAttempts: MaxJobAttempts + 1}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := tt.job.Validate(); !errors.Is(err, ErrInvalidJob) {
				t.Errorf("Validate() = %v, want ErrInvalidJob", err)
			}
		})
	}
}
