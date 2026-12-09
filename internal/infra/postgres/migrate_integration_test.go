//go:build integration

package postgres

import (
	"context"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
	"github.com/axeldegouyon/escale/migrations"
)

// countRows returns the result of a SELECT count(*) query.
func countRows(t *testing.T, pool *pgxpool.Pool, query string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), query).Scan(&n); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return n
}

// tableExists reports whether the table exists in the database.
func tableExists(t *testing.T, pool *pgxpool.Pool, table string) bool {
	t.Helper()
	var exists bool
	if err := pool.QueryRow(context.Background(), "SELECT to_regclass($1) IS NOT NULL", table).Scan(&exists); err != nil {
		t.Fatalf("check table %s: %v", table, err)
	}
	return exists
}

// US-03: pending migrations run once, inside a transaction, before traffic is served.
func TestMigrateAppliesPendingMigrationsOnce(t *testing.T) {
	ctx := context.Background()
	pool := pgtest.NewPool(t)
	fsys := fstest.MapFS{
		"0001_notes.sql": {Data: []byte("CREATE TABLE notes (id bigint PRIMARY KEY, body text NOT NULL);")},
		"0002_seed.sql":  {Data: []byte("INSERT INTO notes VALUES (1, 'a');\nINSERT INTO notes VALUES (2, 'b');")},
	}

	first, err := Migrate(ctx, pool, fsys, discardLogger)
	if err != nil || first != 2 {
		t.Fatalf("first Migrate() = %d, %v; want 2, nil", first, err)
	}
	second, err := Migrate(ctx, pool, fsys, discardLogger)
	if err != nil || second != 0 {
		t.Fatalf("second Migrate() = %d, %v; want 0, nil", second, err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM notes"); n != 2 {
		t.Errorf("notes has %d rows, want 2: the seed ran more than once", n)
	}

	fsys["0003_tags.sql"] = &fstest.MapFile{Data: []byte("ALTER TABLE notes ADD COLUMN tag text;")}
	third, err := Migrate(ctx, pool, fsys, discardLogger)
	if err != nil || third != 1 {
		t.Fatalf("Migrate() after adding a migration = %d, %v; want 1, nil", third, err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM schema_migrations"); n != 3 {
		t.Errorf("schema_migrations has %d rows, want 3", n)
	}
}

func TestMigrateAppliesNothingWhenAMigrationFails(t *testing.T) {
	pool := pgtest.NewPool(t)
	fsys := fstest.MapFS{
		"0001_good.sql":   {Data: []byte("CREATE TABLE good (id bigint PRIMARY KEY);")},
		"0002_broken.sql": {Data: []byte("CREATE TABLE broken (id bigint REFERENCES missing (id));")},
	}

	applied, err := Migrate(context.Background(), pool, fsys, discardLogger)

	if err == nil || !strings.Contains(err.Error(), "0002_broken.sql") {
		t.Fatalf("Migrate() = %d, %v; want an error naming 0002_broken.sql", applied, err)
	}
	if tableExists(t, pool, "good") || tableExists(t, pool, "schema_migrations") {
		t.Error("a migration before the failing one stayed applied; the run must be all or nothing")
	}
}

// US-03: two instances starting together; a database lock lets only one apply the migrations.
func TestMigrateLetsOneInstanceApplyTheMigrations(t *testing.T) {
	ctx := context.Background()
	databaseURL := pgtest.NewDatabase(t)
	fsys := fstest.MapFS{
		// The sleep keeps the first instance inside its transaction while the others arrive.
		"0001_runs.sql": {Data: []byte("CREATE TABLE runs (n int);\nINSERT INTO runs VALUES (1);\nSELECT pg_sleep(0.5);")},
	}

	const instances = 3
	applied := make([]int, instances)
	errs := make([]error, instances)
	var wg sync.WaitGroup
	for i := range instances {
		pool, err := pgxpool.New(ctx, databaseURL)
		if err != nil {
			t.Fatalf("open pool %d: %v", i, err)
		}
		t.Cleanup(pool.Close)
		wg.Go(func() {
			applied[i], errs[i] = Migrate(ctx, pool, fsys, discardLogger)
		})
	}
	wg.Wait()

	total := 0
	for i := range instances {
		if errs[i] != nil {
			t.Errorf("instance %d: Migrate() error = %v", i, errs[i])
		}
		total += applied[i]
	}
	if total != 1 {
		t.Errorf("the instances applied %d migrations in total, want exactly 1", total)
	}
	check, err := pgx.Connect(ctx, databaseURL)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer func() { _ = check.Close(ctx) }()
	var runs int
	if err := check.QueryRow(ctx, "SELECT count(*) FROM runs").Scan(&runs); err != nil || runs != 1 {
		t.Errorf("runs has %d rows (%v), want 1", runs, err)
	}
}

func TestMigrateAppliesTheEmbeddedMigrations(t *testing.T) {
	ctx := context.Background()
	pool := pgtest.NewPool(t)
	embedded, err := loadMigrations(migrations.FS)
	if err != nil {
		t.Fatalf("loadMigrations() error = %v", err)
	}

	applied, err := Migrate(ctx, pool, migrations.FS, discardLogger)

	if err != nil || applied != len(embedded) {
		t.Fatalf("Migrate(migrations.FS) = %d, %v; want %d, nil", applied, err, len(embedded))
	}
	if n := countRows(t, pool, "SELECT count(*) FROM pg_extension WHERE extname = 'vector'"); n != 1 {
		t.Error("the vector extension is not installed after the migrations")
	}
}

func TestMigrateExplainsAMissingVectorExtension(t *testing.T) {
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, pgtest.NewBareDatabase(t))
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	t.Cleanup(pool.Close)

	_, err = Migrate(ctx, pool, migrations.FS, discardLogger)

	if err == nil {
		t.Fatal("Migrate() succeeded without the vector extension and without superuser rights")
	}
	for _, want := range []string{"0001_vector_extension.sql", "superuser"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("Migrate() error = %q, want it to mention %q", err, want)
		}
	}
}
