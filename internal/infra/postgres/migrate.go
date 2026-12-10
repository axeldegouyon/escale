package postgres

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"path"
	"regexp"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// startupLockKey identifies the advisory lock an instance holds while it
// migrates the schema or re-encrypts the stored secrets at startup, so that
// instances starting together take turns. Any constant works as long as
// nothing else uses it; this one spells "escale".
const startupLockKey int64 = 0x657363616c65

// createMigrationsTable creates the table that records applied migrations.
const createMigrationsTable = `CREATE TABLE IF NOT EXISTS schema_migrations (
	version    bigint      PRIMARY KEY,
	name       text        NOT NULL,
	applied_at timestamptz NOT NULL DEFAULT now()
)`

// migrationFileName matches a migration file name: a version number, an
// underscore and a lowercase description, such as 0002_job_queue.sql.
var migrationFileName = regexp.MustCompile(`^(\d+)_([a-z0-9_]+)\.sql$`)

// migration is one schema change, read from a SQL file.
type migration struct {
	version int64
	name    string
	sql     string
}

// Migrate brings the schema up to date before the instance serves traffic.
// It applies the pending migrations of fsys in version order, all in one
// transaction: either every pending migration is applied and recorded, or
// none is. The transaction first takes an advisory lock, so when several
// instances start together one applies the migrations and the others, once
// the lock is released, find nothing pending.
//
// ctx bounds the whole run, waiting for the lock included. pool is the
// database. fsys holds the migration files at its root. logger receives one
// line per applied migration. It returns the number of migrations applied,
// or an error naming the migration that failed; then nothing is applied.
func Migrate(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS, logger *slog.Logger) (int, error) {
	migrations, err := loadMigrations(fsys)
	if err != nil {
		return 0, err
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("begin the migration transaction: %w", err)
	}
	// Rolls back on every early return; it has no effect after Commit.
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", startupLockKey); err != nil {
		return 0, fmt.Errorf("take the migration lock: %w", err)
	}
	if _, err := tx.Exec(ctx, createMigrationsTable); err != nil {
		return 0, fmt.Errorf("create the schema_migrations table: %w", err)
	}
	applied, err := appliedVersions(ctx, tx)
	if err != nil {
		return 0, err
	}

	count := 0
	for _, m := range migrations {
		if _, done := applied[m.version]; done {
			delete(applied, m.version)
			continue
		}
		if _, err := tx.Exec(ctx, m.sql); err != nil {
			return 0, fmt.Errorf("apply migration %s: %w", m.name, withHint(err))
		}
		if _, err := tx.Exec(ctx, "INSERT INTO schema_migrations (version, name) VALUES ($1, $2)", m.version, m.name); err != nil {
			return 0, fmt.Errorf("record migration %s: %w", m.name, err)
		}
		logger.InfoContext(ctx, "migration applied", "migration", m.name)
		count++
	}
	if len(applied) > 0 {
		logger.WarnContext(ctx, "the database holds migrations this version does not know: a newer version has upgraded it",
			"versions", slices.Sorted(maps.Keys(applied)))
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, fmt.Errorf("commit the migrations: %w", err)
	}
	return count, nil
}

// loadMigrations reads the .sql files at the root of fsys, sorted by version.
//
// It returns the migrations, or an error when a file name does not follow
// <version>_<description>.sql, when two files share a version, or when a
// file cannot be read.
func loadMigrations(fsys fs.FS) ([]migration, error) {
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, fmt.Errorf("list the migrations: %w", err)
	}
	var migrations []migration
	names := map[int64]string{}
	for _, entry := range entries {
		if entry.IsDir() || path.Ext(entry.Name()) != ".sql" {
			continue
		}
		match := migrationFileName.FindStringSubmatch(entry.Name())
		if match == nil {
			return nil, fmt.Errorf("migration %q: the name must be <version>_<description>.sql, such as 0002_job_queue.sql", entry.Name())
		}
		version, err := strconv.ParseInt(match[1], 10, 64)
		if err != nil || version <= 0 {
			return nil, fmt.Errorf("migration %q: the version must be a positive number", entry.Name())
		}
		if other, taken := names[version]; taken {
			return nil, fmt.Errorf("migrations %q and %q share version %d", other, entry.Name(), version)
		}
		content, err := fs.ReadFile(fsys, entry.Name())
		if err != nil {
			return nil, fmt.Errorf("read migration %q: %w", entry.Name(), err)
		}
		names[version] = entry.Name()
		migrations = append(migrations, migration{version: version, name: entry.Name(), sql: string(content)})
	}
	slices.SortFunc(migrations, func(a, b migration) int { return cmp.Compare(a.version, b.version) })
	return migrations, nil
}

// appliedVersions returns the set of versions recorded in schema_migrations,
// or an error when the table cannot be read.
func appliedVersions(ctx context.Context, tx pgx.Tx) (map[int64]struct{}, error) {
	rows, err := tx.Query(ctx, "SELECT version FROM schema_migrations")
	if err != nil {
		return nil, fmt.Errorf("read the applied migrations: %w", err)
	}
	versions, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return nil, fmt.Errorf("read the applied migrations: %w", err)
	}
	applied := make(map[int64]struct{}, len(versions))
	for _, v := range versions {
		applied[v] = struct{}{}
	}
	return applied, nil
}

// withHint appends the server's hint to a PostgreSQL error, such as the
// reminder that only a superuser can create an extension, so the operator
// sees it in the startup error.
//
// err is the error of a failed statement. It returns err, extended with the
// hint when there is one.
func withHint(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Hint != "" {
		return fmt.Errorf("%w (hint: %s)", err, pgErr.Hint)
	}
	return err
}
