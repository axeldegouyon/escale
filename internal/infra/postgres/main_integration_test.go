//go:build integration

package postgres

import (
	"io"
	"log/slog"
	"testing"

	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

// TestMain shares one PostgreSQL container between the tests of the package.
func TestMain(m *testing.M) {
	pgtest.Main(m)
}

// discardLogger drops every record.
var discardLogger = slog.New(slog.NewTextHandler(io.Discard, nil))
