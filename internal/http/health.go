package http

import (
	"context"
	"log/slog"
	"net/http"
	"time"
)

// readinessTimeout bounds the database check of the readiness probe, so a
// hung database fails the probe instead of hanging it.
const readinessTimeout = 2 * time.Second

// Pinger reports whether a dependency answers. *pgxpool.Pool satisfies it.
type Pinger interface {
	// Ping returns nil when the dependency answers before ctx ends.
	Ping(ctx context.Context) error
}

// HealthHandler answers the liveness and readiness probes (US-04).
type HealthHandler struct {
	database Pinger
	logger   *slog.Logger
}

// NewHealthHandler returns the probe handler.
//
// database is checked by the readiness probe; logger receives a warning when
// that check fails. It returns the handler.
func NewHealthHandler(database Pinger, logger *slog.Logger) *HealthHandler {
	return &HealthHandler{database: database, logger: logger}
}

// GetHealth answers the liveness probe: 200 while the process runs. It checks
// no dependency, so a database outage never makes an orchestrator restart
// healthy instances. It never fails.
func (h *HealthHandler) GetHealth(_ context.Context, _ GetHealthRequestObject) (GetHealthResponseObject, error) {
	return GetHealth200JSONResponse{Status: ProbeStatusStatusOk}, nil
}

// GetReadiness answers the readiness probe: 200 when the database answers
// within readinessTimeout, and 503 otherwise, with a warning in the logs.
//
// ctx is the request context. It never returns an error: an unreachable
// database is a valid answer of this operation.
func (h *HealthHandler) GetReadiness(ctx context.Context, _ GetReadinessRequestObject) (GetReadinessResponseObject, error) {
	pingCtx, cancel := context.WithTimeout(ctx, readinessTimeout)
	defer cancel()
	if err := h.database.Ping(pingCtx); err != nil {
		h.logger.WarnContext(ctx, "not ready: the database does not answer", "error", err)
		problem := newProblem(http.StatusServiceUnavailable, "The service is not ready to handle requests.")
		return GetReadiness503ApplicationProblemPlusJSONResponse{UnavailableApplicationProblemPlusJSONResponse(problem)}, nil
	}
	return GetReadiness200JSONResponse{Status: ProbeStatusStatusOk}, nil
}
