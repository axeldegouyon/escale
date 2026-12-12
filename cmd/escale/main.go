// Command escale runs the Escale support engine: one binary that serves the
// public API on top of PostgreSQL.
//
// It is configured through environment variables (see internal/config). On
// start it waits for the database, applies the pending migrations, moves the
// stored secrets to the current master key, then serves the API, and the
// metrics when they are on, until it receives SIGINT or SIGTERM, when it
// stops gracefully.
//
// One command runs instead of the server: "escale setup-link" prints the
// link that sets up the first administrator (see setup.go).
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

	"github.com/axeldegouyon/escale/internal/app/identity"
	"github.com/axeldegouyon/escale/internal/app/jobs"
	"github.com/axeldegouyon/escale/internal/config"
	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/infra/aesgcm"
	"github.com/axeldegouyon/escale/internal/infra/argon2id"
	"github.com/axeldegouyon/escale/internal/infra/clock"
	"github.com/axeldegouyon/escale/internal/infra/hmacjwt"
	"github.com/axeldegouyon/escale/internal/infra/postgres"
	"github.com/axeldegouyon/escale/internal/infra/prom"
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

// main runs Escale, or the command its first argument names, and exits
// with status 1 and a message on stderr when it cannot start or stops on an
// error.
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	var err error
	switch {
	case len(os.Args) < 2:
		err = run(ctx, os.Getenv, os.Stdout)
	case os.Args[1] == setupLinkCommand:
		err = runSetupLink(ctx, os.Args[2:], os.Getenv, os.Stdout, os.Stderr)
	default:
		err = fmt.Errorf("unknown command %q: run escale without arguments to serve, or escale %s -h", os.Args[1], setupLinkCommand)
	}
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
	auth, staff, err := newIdentityServices(cfg, pool, logger)
	if err != nil {
		return err
	}
	if err := adviseSetup(bootCtx, staff, logger); err != nil {
		return err
	}

	jobQueue := postgres.NewJobQueue(pool, clock.System{})
	runner, err := jobs.NewRunner(jobQueue, jobHandlers(), logger, jobs.Options{})
	if err != nil {
		return fmt.Errorf("build the job runner: %w", err)
	}

	deps := rest.Dependencies{Logger: logger, Database: pool, StaffSessions: auth, StaffAccounts: staff}
	var metricsServer *http.Server
	if cfg.MetricsAddr != "" {
		metrics := prom.NewMetrics(version, pool)
		deps.RequestMetrics = metrics
		metricsServer = rest.NewServer(cfg.MetricsAddr, metrics.Handler(logger), logger)
	}
	router, err := rest.NewRouter(deps)
	if err != nil {
		return fmt.Errorf("build the router: %w", err)
	}
	endpoints := []endpoint{{name: "api", server: rest.NewServer(cfg.HTTPAddr, router, logger)}}
	if metricsServer != nil {
		endpoints = append(endpoints, endpoint{name: "metrics", server: metricsServer})
	}

	// The jobs stop with the servers, including when a server fails.
	jobsCtx, stopJobs := context.WithCancel(ctx)
	jobsDone := make(chan struct{})
	go func() {
		defer close(jobsDone)
		runner.Run(jobsCtx)
	}()
	err = serve(ctx, logger, endpoints...)
	stopJobs()
	<-jobsDone
	return err
}

// jobHandlers returns the handler of each background job kind. The modules
// add theirs as their stories land: emails (US-33), embeddings (US-16),
// webhooks (US-45), retention (US-47).
func jobHandlers() map[domain.JobKind]jobs.Handler {
	return map[domain.JobKind]jobs.Handler{}
}

// newIdentityServices builds the staff sign-in and account services on
// pool. The access tokens are signed with a key derived from the master key.
//
// cfg holds the master key; logger receives the security events. It returns
// the services, or an error when the master key cannot derive a signing key.
func newIdentityServices(cfg config.Config, pool *pgxpool.Pool, logger *slog.Logger) (*identity.AuthService, *identity.StaffService, error) {
	tokens, err := hmacjwt.NewTokens([]byte(cfg.MasterKey.Reveal()))
	if err != nil {
		return nil, nil, fmt.Errorf("load the access token key: %w", err)
	}
	hasher, err := argon2id.NewHasher(argon2id.DefaultConcurrency())
	if err != nil {
		return nil, nil, fmt.Errorf("build the password hasher: %w", err)
	}
	staffRepo := postgres.NewStaffRepository(pool)
	sessions := postgres.NewSessionRepository(pool)
	unit := postgres.NewUnitOfWork(pool)
	systemClock := clock.System{}
	auth := identity.NewAuthService(identity.AuthDependencies{
		Staff: staffRepo, Sessions: sessions, Hasher: hasher, Tokens: tokens,
		Unit: unit, Clock: systemClock, Logger: logger,
	})
	staff := identity.NewStaffService(identity.StaffDependencies{
		Staff: staffRepo, Sessions: sessions, Links: postgres.NewOneTimeTokenRepository(pool),
		Hasher: hasher, Unit: unit, Clock: systemClock,
	})
	return auth, staff, nil
}

// adviseSetup tells the operator how to set up the first administrator when
// no administrator can sign in, as on a first start.
//
// It returns the error of the database.
func adviseSetup(ctx context.Context, staff *identity.StaffService, logger *slog.Logger) error {
	needed, err := staff.NeedsSetup(ctx)
	if err != nil {
		return fmt.Errorf("check for an administrator: %w", err)
	}
	if needed {
		logger.WarnContext(ctx, "no administrator can sign in yet: on the server, run "+
			"escale "+setupLinkCommand+" -email ADDRESS -name NAME to get the setup link of the first administrator")
	}
	return nil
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

// endpoint is an HTTP server and the name it goes by in the logs.
type endpoint struct {
	// name is "api" or "metrics".
	name   string
	server *http.Server
}

// serve listens on the address of every endpoint, then serves them all until
// ctx is canceled or one of them fails, and gives in-flight requests up to
// shutdownTimeout to finish. No endpoint serves unless all of them can
// listen, so a taken port stops the start.
//
// ctx ends the serving when canceled. logger receives the lifecycle lines.
// It returns nil after a graceful stop, or the error that prevented
// listening, stopped an endpoint, or cut the shutdown short.
func serve(ctx context.Context, logger *slog.Logger, endpoints ...endpoint) error {
	listeners := make([]net.Listener, 0, len(endpoints))
	for _, e := range endpoints {
		listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", e.server.Addr)
		if err != nil {
			for _, opened := range listeners {
				_ = opened.Close()
			}
			return fmt.Errorf("listen on %s for the %s: %w", e.server.Addr, e.name, err)
		}
		listeners = append(listeners, listener)
	}

	served := make(chan error, len(endpoints))
	for i, e := range endpoints {
		go func() {
			err := e.server.Serve(listeners[i])
			if !errors.Is(err, http.ErrServerClosed) {
				err = fmt.Errorf("serve the %s: %w", e.name, err)
			}
			served <- err
		}()
		logger.Info("listening", "endpoint", e.name, "addr", listeners[i].Addr().String())
	}

	running := len(endpoints)
	var failure error
	select {
	case err := <-served:
		running--
		if !errors.Is(err, http.ErrServerClosed) {
			failure = err
		}
	case <-ctx.Done():
	}

	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
	defer cancel()
	for _, e := range endpoints {
		if err := e.server.Shutdown(shutdownCtx); err != nil && failure == nil {
			failure = fmt.Errorf("shut down the %s server: %w", e.name, err)
		}
	}
	for ; running > 0; running-- {
		if err := <-served; !errors.Is(err, http.ErrServerClosed) && failure == nil {
			failure = err
		}
	}
	if failure != nil {
		return failure
	}
	logger.Info("stopped")
	return nil
}
