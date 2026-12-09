//go:build integration

package postgres

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

// newItemsDatabase returns a unit of work and its pool on a database with an
// items table.
func newItemsDatabase(t *testing.T) (*UnitOfWork, *pgxpool.Pool) {
	t.Helper()
	pool := pgtest.NewPool(t)
	if _, err := pool.Exec(context.Background(), "CREATE TABLE items (name text NOT NULL)"); err != nil {
		t.Fatalf("create table: %v", err)
	}
	return NewUnitOfWork(pool), pool
}

// insertItem inserts name through the connection bound to ctx, as a repository would.
func insertItem(ctx context.Context, pool *pgxpool.Pool, name string) error {
	_, err := Conn(ctx, pool).Exec(ctx, "INSERT INTO items (name) VALUES ($1)", name)
	return err
}

func TestWithinTxCommitsWhenFnSucceeds(t *testing.T) {
	uow, pool := newItemsDatabase(t)

	err := uow.WithinTx(context.Background(), func(ctx context.Context) error {
		if err := insertItem(ctx, pool, "ticket"); err != nil {
			return err
		}
		return insertItem(ctx, pool, "outbox job")
	})

	if err != nil {
		t.Fatalf("WithinTx() error = %v", err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM items"); n != 2 {
		t.Errorf("items has %d rows, want 2", n)
	}
}

func TestWithinTxRollsBackWhenFnFails(t *testing.T) {
	uow, pool := newItemsDatabase(t)
	errNotify := errors.New("notification refused")

	err := uow.WithinTx(context.Background(), func(ctx context.Context) error {
		if err := insertItem(ctx, pool, "ticket"); err != nil {
			return err
		}
		return errNotify
	})

	if !errors.Is(err, errNotify) {
		t.Fatalf("WithinTx() error = %v, want the error of fn", err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM items"); n != 0 {
		t.Errorf("items has %d rows, want 0: the ticket was saved without its job", n)
	}
}

func TestWithinTxRollsBackWhenFnPanics(t *testing.T) {
	uow, pool := newItemsDatabase(t)

	func() {
		defer func() {
			if recover() == nil {
				t.Fatal("the panic of fn was swallowed")
			}
		}()
		_ = uow.WithinTx(context.Background(), func(ctx context.Context) error {
			if err := insertItem(ctx, pool, "ticket"); err != nil {
				return err
			}
			panic("bug in fn")
		})
	}()

	if n := countRows(t, pool, "SELECT count(*) FROM items"); n != 0 {
		t.Errorf("items has %d rows, want 0 after a panic", n)
	}
	if stat := pool.Stat(); stat.AcquiredConns() != 0 {
		t.Errorf("%d connections still acquired: the panic leaked the transaction's connection", stat.AcquiredConns())
	}
}

func TestWithinTxJoinsTheCallersTransaction(t *testing.T) {
	uow, pool := newItemsDatabase(t)
	errLater := errors.New("later step failed")

	err := uow.WithinTx(context.Background(), func(ctx context.Context) error {
		if err := uow.WithinTx(ctx, func(inner context.Context) error {
			return insertItem(inner, pool, "saved by a nested call")
		}); err != nil {
			return err
		}
		return errLater
	})

	if !errors.Is(err, errLater) {
		t.Fatalf("WithinTx() error = %v, want the outer error", err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM items"); n != 0 {
		t.Errorf("items has %d rows, want 0: the nested call committed on its own", n)
	}
}

func TestConnUsesThePoolOutsideATransaction(t *testing.T) {
	_, pool := newItemsDatabase(t)

	if err := insertItem(context.Background(), pool, "direct"); err != nil {
		t.Fatalf("insert through the pool: %v", err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM items"); n != 1 {
		t.Errorf("items has %d rows, want 1", n)
	}
}
