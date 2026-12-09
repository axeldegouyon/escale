package logging

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
)

// decodeLines parses each JSON log line written to buf.
func decodeLines(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var records []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(buf.String()), "\n") {
		if line == "" {
			continue
		}
		var record map[string]any
		if err := json.Unmarshal([]byte(line), &record); err != nil {
			t.Fatalf("log line is not JSON: %q: %v", line, err)
		}
		records = append(records, record)
	}
	return records
}

func TestNewWritesJSONWithTheRequestID(t *testing.T) {
	var buf bytes.Buffer
	logger := New(&buf, slog.LevelInfo).With("component", "test")

	ctx := WithRequestID(context.Background(), "req-123")
	logger.InfoContext(ctx, "with id")
	logger.Info("without id")

	records := decodeLines(t, &buf)
	if len(records) != 2 {
		t.Fatalf("got %d log lines, want 2", len(records))
	}
	if got := records[0]["request_id"]; got != "req-123" {
		t.Errorf("request_id = %v, want req-123", got)
	}
	if got := records[0]["component"]; got != "test" {
		t.Errorf("component = %v, want test (attributes from With must be kept)", got)
	}
	if _, ok := records[1]["request_id"]; ok {
		t.Errorf("record without a request ID in context has request_id = %v", records[1]["request_id"])
	}
}

func TestNewDropsRecordsBelowTheLevel(t *testing.T) {
	var buf bytes.Buffer
	logger := New(&buf, slog.LevelWarn)

	logger.Info("dropped")
	logger.Warn("kept")

	records := decodeLines(t, &buf)
	if len(records) != 1 || records[0]["msg"] != "kept" {
		t.Fatalf("records = %v, want only the warning", records)
	}
}

func TestRequestIDIsAbsentFromAPlainContext(t *testing.T) {
	if id, ok := RequestID(context.Background()); ok {
		t.Fatalf("RequestID() = %q, true; want false", id)
	}
	if _, ok := RequestID(WithRequestID(context.Background(), "")); ok {
		t.Fatal("RequestID() reports an empty ID as present")
	}
}
