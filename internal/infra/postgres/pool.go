// Package postgres is the PostgreSQL adapter of Escale: the connection pool,
// the migrations applied at startup, the unit of work, and (story by story)
// the repositories that implement the domain's ports.
//
// Queries are always parameterized, and the role Escale connects with needs
// no superuser rights.
package postgres

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// minServerVersion is the oldest PostgreSQL release supported (16.0), in the
// format of the server_version_num setting.
const minServerVersion = 160000

// Delays between two connection attempts while the database is starting.
const (
	firstRetryDelay = 500 * time.Millisecond
	maxRetryDelay   = 5 * time.Second
)

// Connect opens a connection pool and waits until the database answers,
// retrying with a growing delay until ctx ends, so an instance that starts
// before its database (a fresh install, a restart) does not crash. It then
// checks that the server runs PostgreSQL 16 or later.
//
// ctx bounds the whole wait. databaseURL is the connection URL; it is never
// quoted in errors or logs, since it holds the password. logger receives one
// line per failed attempt. It returns the pool, or an error when the URL is
// invalid, the database never answers before ctx ends, or the server is too
// old.
func Connect(ctx context.Context, databaseURL string, logger *slog.Logger) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		// The parse error may quote the URL, so it is not wrapped.
		return nil, errors.New("the database URL is not a valid PostgreSQL connection URL")
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("create connection pool: %w", err)
	}
	if err := waitUntilReachable(ctx, pool, logger); err != nil {
		pool.Close()
		return nil, err
	}
	if err := checkServerVersion(ctx, pool); err != nil {
		pool.Close()
		return nil, err
	}
	return pool, nil
}

// waitUntilReachable pings the database until it answers, doubling the delay
// between attempts up to maxRetryDelay. A refused login or a missing
// database is reported at once, since waiting cannot fix it.
//
// ctx bounds the wait. It returns nil once a ping succeeds, or the last ping
// error when ctx ends first or the error is permanent.
func waitUntilReachable(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) error {
	delay := firstRetryDelay
	for {
		err := pool.Ping(ctx)
		if err == nil {
			return nil
		}
		if isPermanentConnectError(err) {
			return fmt.Errorf("database refused the connection: %w", err)
		}
		logger.WarnContext(ctx, "database not reachable yet, retrying", "error", err, "retry_in", delay.String())
		select {
		case <-ctx.Done():
			return fmt.Errorf("database not reachable: %w", err)
		case <-time.After(delay):
		}
		delay = min(delay*2, maxRetryDelay)
	}
}

// isPermanentConnectError reports whether err is a server answer that a retry
// cannot change: invalid credentials (SQLSTATE class 28) or a database that
// does not exist (3D000).
func isPermanentConnectError(err error) bool {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return false
	}
	return strings.HasPrefix(pgErr.Code, "28") || pgErr.Code == "3D000"
}

// checkServerVersion returns an error naming the server's version when it is
// older than PostgreSQL 16, or when the version cannot be read.
func checkServerVersion(ctx context.Context, pool *pgxpool.Pool) error {
	var versionNum int
	var version string
	err := pool.QueryRow(ctx,
		"SELECT current_setting('server_version_num')::int, current_setting('server_version')",
	).Scan(&versionNum, &version)
	if err != nil {
		return fmt.Errorf("read the PostgreSQL version: %w", err)
	}
	if versionNum < minServerVersion {
		return fmt.Errorf("PostgreSQL 16 or later is required, the server runs %s", version)
	}
	return nil
}
