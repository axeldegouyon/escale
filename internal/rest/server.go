package rest

import (
	"log/slog"
	"net/http"
	"time"
)

// Server limits. They bound slow and idle clients; a handler that streams,
// such as a chat answer, lifts the write deadline of its own response with
// http.ResponseController.
const (
	readHeaderTimeout = 10 * time.Second
	readTimeout       = 60 * time.Second
	writeTimeout      = 60 * time.Second
	idleTimeout       = 120 * time.Second
	maxHeaderBytes    = 64 << 10
)

// NewServer returns an HTTP server with Escale's bounded timeouts and header
// size, for the API or the metrics.
//
// addr is the listen address, such as ":8080". handler serves every request,
// usually a *Router. logger receives the server's own errors, such as broken
// connections, at warn level. It returns the server, not yet started.
func NewServer(addr string, handler http.Handler, logger *slog.Logger) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: readHeaderTimeout,
		ReadTimeout:       readTimeout,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       idleTimeout,
		MaxHeaderBytes:    maxHeaderBytes,
		ErrorLog:          slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}
}
