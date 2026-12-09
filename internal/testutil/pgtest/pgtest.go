//go:build integration

// Package pgtest runs one disposable PostgreSQL server, with pgvector, per
// test binary, and gives each test its own database. As in production, the
// databases belong to a role without superuser rights, and the superuser
// installs the vector extension.
//
// It needs Docker, and is compiled only with the integration build tag:
//
//	go test -tags integration ./...
package pgtest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net"
	"net/url"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/testcontainers/testcontainers-go"
	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
)

// Image is the PostgreSQL image of the tests, the same as in docker-compose.yml.
const Image = "pgvector/pgvector:0.8.7-pg18-trixie"

// Roles of the test server.
const (
	superuser = "postgres"
	appRole   = "escale_test"
)

// startTimeout bounds the start of the container, image download included.
const startTimeout = 5 * time.Minute

// server is the PostgreSQL container shared by the tests of one binary.
var server struct {
	once            sync.Once
	container       *tcpostgres.PostgresContainer
	hostPort        string
	superPassword   string
	appRolePassword string
	err             error
}

// Main runs the tests of a package, then stops the server if a test started
// it. Call it from the package's TestMain:
//
//	func TestMain(m *testing.M) { pgtest.Main(m) }
func Main(m *testing.M) {
	code := m.Run()
	if server.container != nil {
		if err := testcontainers.TerminateContainer(server.container); err != nil {
			fmt.Fprintln(os.Stderr, "pgtest: stop the PostgreSQL container:", err)
		}
	}
	os.Exit(code)
}

// NewDatabase creates an empty database for t, with the vector extension
// installed, owned by a role without superuser rights. The database is
// dropped when t ends.
//
// It returns the URL to connect as the owner role, and fails t when Docker
// or PostgreSQL is unavailable.
func NewDatabase(t testing.TB) string {
	t.Helper()
	return newDatabase(t, true)
}

// NewBareDatabase is NewDatabase without the vector extension, to test what
// happens when an operator forgot to install it.
func NewBareDatabase(t testing.TB) string {
	t.Helper()
	return newDatabase(t, false)
}

// NewPool returns a connection pool on a new database (see NewDatabase),
// closed when t ends.
func NewPool(t testing.TB) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), NewDatabase(t))
	if err != nil {
		t.Fatalf("pgtest: open a pool: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// newDatabase creates a database for t, installing the vector extension when
// withVector is set, and returns the owner role's URL.
func newDatabase(t testing.TB, withVector bool) string {
	t.Helper()
	server.once.Do(start)
	if server.err != nil {
		t.Fatalf("pgtest: start PostgreSQL: %v", server.err)
	}

	name := "test_" + randomHex(8)
	quoted := pgx.Identifier{name}.Sanitize()
	adminExec(t, "postgres", "CREATE DATABASE "+quoted+" OWNER "+pgx.Identifier{appRole}.Sanitize())
	t.Cleanup(func() {
		adminExec(t, "postgres", "DROP DATABASE "+quoted+" WITH (FORCE)")
	})
	if withVector {
		adminExec(t, name, "CREATE EXTENSION vector")
	}
	return databaseURL(appRole, server.appRolePassword, name)
}

// start launches the shared container and creates the owner role. It records
// the failure in server.err instead of failing a test, since it runs once.
func start() {
	ctx, cancel := context.WithTimeout(context.Background(), startTimeout)
	defer cancel()

	server.superPassword = randomHex(16)
	server.appRolePassword = randomHex(16)
	container, err := tcpostgres.Run(ctx, Image,
		tcpostgres.WithUsername(superuser),
		tcpostgres.WithPassword(server.superPassword),
		tcpostgres.WithDatabase("postgres"),
		tcpostgres.BasicWaitStrategies(),
	)
	if err != nil {
		server.err = err
		return
	}
	server.container = container

	host, err := container.Host(ctx)
	if err != nil {
		server.err = err
		return
	}
	port, err := container.MappedPort(ctx, "5432/tcp")
	if err != nil {
		server.err = err
		return
	}
	server.hostPort = net.JoinHostPort(host, port.Port())

	conn, err := pgx.Connect(ctx, databaseURL(superuser, server.superPassword, "postgres"))
	if err != nil {
		server.err = err
		return
	}
	defer func() { _ = conn.Close(ctx) }()
	// The password is random hexadecimal, so quoting it as a literal is safe;
	// CREATE ROLE takes no bind parameters.
	_, server.err = conn.Exec(ctx, fmt.Sprintf(
		"CREATE ROLE %s LOGIN PASSWORD '%s' NOSUPERUSER NOCREATEDB NOCREATEROLE",
		pgx.Identifier{appRole}.Sanitize(), server.appRolePassword))
}

// adminExec runs sql as the superuser on database, failing t on error.
func adminExec(t testing.TB, database, sql string) {
	t.Helper()
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, databaseURL(superuser, server.superPassword, database))
	if err != nil {
		t.Fatalf("pgtest: connect as superuser: %v", err)
	}
	defer func() { _ = conn.Close(ctx) }()
	if _, err := conn.Exec(ctx, sql); err != nil {
		t.Fatalf("pgtest: %s: %v", sql, err)
	}
}

// databaseURL returns the URL to connect to database on the test server.
func databaseURL(user, password, database string) string {
	u := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(user, password),
		Host:     server.hostPort,
		Path:     "/" + database,
		RawQuery: "sslmode=disable",
	}
	return u.String()
}

// randomHex returns n random bytes in hexadecimal.
func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b) // crypto/rand.Read never returns an error.
	return hex.EncodeToString(b)
}
