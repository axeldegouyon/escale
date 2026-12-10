// Command escale runs the Escale support engine: one binary that serves the
// public API on top of PostgreSQL.
//
// It is configured through environment variables (see internal/config). On
// start it waits for the database, applies the pending migrations, moves the
// stored secrets to the current master key, then serves HTTP until it
// receives SIGINT or SIGTERM, when it stops gracefully.
//
// This file is the composition root: the only place that knows the concrete
// adapters and wires them into the application.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/config"
	"github.com/axeldegouyon/escale/internal/infra/aesgcm"
	"github.com/axeldegouyon/escale/internal/infra/postgres"
	"github.com/axeldegouyon/escale/internal/logging"
	"github.com/axeldegouyon/escale/internal/rest"
	"github.com/axeldegouyon/escale/migrations"
)

// version is the release version, set at build time with
// -ldflags "-X main.version=v1.2.3".
var version = "dev"

const (
	// bootTimeout bounds the wait for the database, the migrations and the
	// re-encryption of the stored secrets.
	bootTimeout = 60 * time.Second
	// shutdownTimeout bounds the time given to in-flight requests on stop.
	shutdownTimeout = 20 * time.Second
)

// main runs Escale and exits with status 1 and a message on stderr when it
// cannot start or stops on an error.
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err := run(ctx, os.Getenv, os.Stdout)
	stop()
	if err != nil {
		fmt.Fprintln(os.Stderr, "escale:", err)
		os.Exit(1)
	}
}

// run wires the application from the environment and serves HTTP until ctx
// is canceled.
//
// ctx ends the server when canceled. getenv looks up environment variables,
// usually os.Getenv. logOutput receives the JSON logs. It returns nil after a
// graceful stop, or the error that prevented starting or serving.
func run(ctx context.Context, getenv func(string) string, logOutput io.Writer) error {
	cfg, err := config.Load(getenv)
	if err != nil {
		return err
	}
	logger := logging.New(logOutput, cfg.LogLevel)
	slog.SetDefault(logger)
	logger.Info("starting escale", "version", version)

	bootCtx, cancelBoot := context.WithTimeout(ctx, bootTimeout)
	defer cancelBoot()
	pool, err := postgres.Connect(bootCtx, cfg.DatabaseURL.Reveal(), logger)
	if err != nil {
		return fmt.Errorf("connect to the database: %w", err)
	}
	defer pool.Close()
	applied, err := postgres.Migrate(bootCtx, pool, migrations.FS, logger)
	if err != nil {
		return fmt.Errorf("migrate the database: %w", err)
	}
	logger.Info("database ready", "migrations_applied", applied)
	if err := reencryptSecrets(bootCtx, cfg, pool, logger); err != nil {
		return err
	}

	router := rest.NewRouter(rest.Dependencies{
		Logger:   logger,
		Database: pool,
	})
	return serve(ctx, rest.NewServer(cfg.HTTPAddr, router, logger), logger)
}

// reencryptSecrets moves the stored secrets sealed with a previous master
// key to the current one, so that a key rotation completes at startup.
//
// ctx bounds the run. cfg holds the master keys. pool is the database.
// logger receives the outcome. It returns an error that says which variable
// to fix when a stored secret was sealed with a master key that is not
// configured, or the error that stopped the re-encryption; then nothing is
// re-encrypted.
func reencryptSecrets(ctx context.Context, cfg config.Config, pool *pgxpool.Pool, logger *slog.Logger) error {
	previous := make([][]byte, len(cfg.PreviousMasterKeys))
	for i, key := range cfg.PreviousMasterKeys {
		previous[i] = []byte(key.Reveal())
	}
	box, err := aesgcm.NewSecretBox([]byte(cfg.MasterKey.Reveal()), previous...)
	if err != nil {
		return fmt.Errorf("load the master keys: %w", err)
	}

	count, err := postgres.ReencryptSecrets(ctx, pool, box)
	if errors.Is(err, aesgcm.ErrUnknownKey) {
		return fmt.Errorf("re-encrypt the stored secrets: %w; add the master key it was sealed with to %s", err, config.EnvPreviousMasterKeys)
	}
	if err != nil {
		return fmt.Errorf("re-encrypt the stored secrets: %w", err)
	}
	if count > 0 {
		logger.InfoContext(ctx, "stored secrets re-encrypted with the current master key", "count", count)
	}
	if len(cfg.PreviousMasterKeys) > 0 {
		logger.InfoContext(ctx, "every stored secret now uses the current master key: the previous keys can be removed from the configuration",
			"variable", config.EnvPreviousMasterKeys)
	}
	return nil
}

// serve listens on server.Addr and serves until ctx is canceled, then gives
// in-flight requests up to shutdownTimeout to finish.
//
// It returns nil after a graceful stop, or the error that prevented
// listening, stopped serving, or cut the shutdown short.
func serve(ctx context.Context, server *http.Server, logger *slog.Logger) error {
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", server.Addr)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", server.Addr, err)
	}
	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()
	logger.Info("listening", "addr", listener.Addr().String())

	select {
	case err := <-served:
		return fmt.Errorf("serve HTTP: %w", err)
	case <-ctx.Done():
	}

	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		return fmt.Errorf("shut down the HTTP server: %w", err)
	}
	if err := <-served; !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("serve HTTP: %w", err)
	}
	logger.Info("stopped")
	return nil
}
