//go:build integration

package postgres

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

func TestConnectReachesTheDatabase(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := Connect(ctx, pgtest.NewDatabase(t), discardLogger)
	if err != nil {
		t.Fatalf("Connect() error = %v", err)
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		t.Errorf("Ping() after Connect() error = %v", err)
	}
}

func TestConnectFailsFastOnAWrongPassword(t *testing.T) {
	const wrongPassword = "not-the-password-0123"
	u, err := url.Parse(pgtest.NewDatabase(t))
	if err != nil {
		t.Fatalf("parse URL: %v", err)
	}
	u.User = url.UserPassword(u.User.Username(), wrongPassword)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	start := time.Now()
	_, err = Connect(ctx, u.String(), discardLogger)

	if err == nil {
		t.Fatal("Connect() succeeded with a wrong password")
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("Connect() took %s; a refused login must fail at once, not retry", elapsed)
	}
	if strings.Contains(err.Error(), wrongPassword) {
		t.Errorf("Connect() error leaks the password: %v", err)
	}
}
