// Package logging builds the structured JSON logger of Escale and carries the
// request ID through contexts, so every log line written while serving a
// request can be correlated with the others.
//
// Logs hold identifiers, never message bodies, email addresses, tokens or keys.
package logging

import (
	"context"
	"io"
	"log/slog"
)

// requestIDKey is the context key of the request ID.
type requestIDKey struct{}

// New returns a logger that writes one JSON object per line to w and drops
// records below level. Records logged with a context that carries a request
// ID (see WithRequestID) get it as the request_id attribute.
//
// w receives the log lines, usually os.Stdout. level is the minimum level
// written. It returns the logger.
func New(w io.Writer, level slog.Leveler) *slog.Logger {
	return slog.New(contextHandler{slog.NewJSONHandler(w, &slog.HandlerOptions{Level: level})})
}

// WithRequestID returns a copy of ctx that carries id as the request ID.
func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestIDKey{}, id)
}

// RequestID returns the request ID carried by ctx, and false when there is none.
func RequestID(ctx context.Context) (string, bool) {
	id, ok := ctx.Value(requestIDKey{}).(string)
	return id, ok && id != ""
}

// contextHandler adds the attributes carried by the record's context to each record.
type contextHandler struct {
	slog.Handler
}

// Handle adds the request ID of ctx, when present, then passes the record on.
// It returns the error of the wrapped handler.
func (h contextHandler) Handle(ctx context.Context, record slog.Record) error {
	if id, ok := RequestID(ctx); ok {
		record.AddAttrs(slog.String("request_id", id))
	}
	return h.Handler.Handle(ctx, record)
}

// WithAttrs returns a handler that adds attrs to every record and keeps
// adding the context attributes.
func (h contextHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return contextHandler{h.Handler.WithAttrs(attrs)}
}

// WithGroup returns a handler that nests the following attributes under name
// and keeps adding the context attributes.
func (h contextHandler) WithGroup(name string) slog.Handler {
	return contextHandler{h.Handler.WithGroup(name)}
}
