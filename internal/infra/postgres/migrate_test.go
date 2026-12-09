package postgres

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/axeldegouyon/escale/migrations"
)

func TestLoadMigrationsSortsByVersion(t *testing.T) {
	fsys := fstest.MapFS{
		"0010_tenth.sql":  {Data: []byte("SELECT 10")},
		"0002_second.sql": {Data: []byte("SELECT 2")},
		"README.md":       {Data: []byte("not a migration")},
		"0001_first.sql":  {Data: []byte("SELECT 1")},
	}

	got, err := loadMigrations(fsys)
	if err != nil {
		t.Fatalf("loadMigrations() error = %v", err)
	}
	want := []string{"0001_first.sql", "0002_second.sql", "0010_tenth.sql"}
	if len(got) != len(want) {
		t.Fatalf("loaded %d migrations, want %d", len(got), len(want))
	}
	for i, m := range got {
		if m.name != want[i] {
			t.Errorf("migration %d = %s, want %s", i, m.name, want[i])
		}
	}
	if got[2].version != 10 || got[2].sql != "SELECT 10" {
		t.Errorf("last migration = %+v, want version 10 with its SQL", got[2])
	}
}

func TestLoadMigrationsRefusesBadNames(t *testing.T) {
	tests := map[string]fstest.MapFS{
		"no version":      {"create_jobs.sql": {Data: []byte("SELECT 1")}},
		"zero version":    {"0000_zero.sql": {Data: []byte("SELECT 1")}},
		"uppercase":       {"0001_Jobs.sql": {Data: []byte("SELECT 1")}},
		"shared version":  {"0001_a.sql": {Data: []byte("SELECT 1")}, "001_b.sql": {Data: []byte("SELECT 2")}},
		"version too big": {"99999999999999999999_big.sql": {Data: []byte("SELECT 1")}},
	}
	for name, fsys := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := loadMigrations(fsys); err == nil {
				t.Fatal("loadMigrations() succeeded, want an error")
			}
		})
	}
}

func TestEmbeddedMigrationsAreWellFormed(t *testing.T) {
	loaded, err := loadMigrations(migrations.FS)
	if err != nil {
		t.Fatalf("loadMigrations(migrations.FS) error = %v", err)
	}
	if len(loaded) == 0 {
		t.Fatal("no embedded migration")
	}
	for _, m := range loaded {
		upper := strings.ToUpper(m.sql)
		for _, forbidden := range []string{"BEGIN;", "COMMIT;", "CONCURRENTLY"} {
			if strings.Contains(upper, forbidden) {
				t.Errorf("%s contains %s, which cannot run in the migration transaction", m.name, forbidden)
			}
		}
	}
}

func TestPermanentConnectErrors(t *testing.T) {
	tests := []struct {
		name      string
		err       error
		permanent bool
	}{
		{"wrong password", &pgconn.PgError{Code: "28P01"}, true},
		{"unknown role", &pgconn.PgError{Code: "28000"}, true},
		{"missing database", fmt.Errorf("connect: %w", &pgconn.PgError{Code: "3D000"}), true},
		{"server starting up", &pgconn.PgError{Code: "57P03"}, false},
		{"network error", errors.New("dial tcp: connection refused"), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := isPermanentConnectError(tt.err); got != tt.permanent {
				t.Errorf("isPermanentConnectError() = %v, want %v", got, tt.permanent)
			}
		})
	}
}

func TestWithHintAddsTheServerHint(t *testing.T) {
	err := withHint(&pgconn.PgError{Message: "permission denied to create extension \"vector\"", Code: "42501", Hint: "Must be superuser to create this extension."})
	if !strings.Contains(err.Error(), "hint: Must be superuser") {
		t.Errorf("withHint() = %q, want the hint", err)
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		t.Error("withHint() hides the original *pgconn.PgError")
	}
	plain := errors.New("plain")
	if withHint(plain).Error() != "plain" {
		t.Error("withHint() changed an error without hint")
	}
}
