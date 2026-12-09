package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
)

// DBTX is what a repository needs to run queries. Both the pool and a
// transaction satisfy it, and so does the DBTX interface of sqlc-generated code.
type DBTX interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, arguments ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, arguments ...any) pgx.Row
}

// txKey is the context key of the transaction bound by UnitOfWork.WithinTx.
type txKey struct{}

// UnitOfWork implements domain.UnitOfWork with PostgreSQL transactions.
type UnitOfWork struct {
	pool *pgxpool.Pool
}

// The compiler checks that UnitOfWork implements the domain port.
var _ domain.UnitOfWork = (*UnitOfWork)(nil)

// NewUnitOfWork returns a unit of work that opens its transactions on pool.
func NewUnitOfWork(pool *pgxpool.Pool) *UnitOfWork {
	return &UnitOfWork{pool: pool}
}

// WithinTx calls fn with a context bound to a new transaction, and commits it
// when fn returns nil. It rolls back when fn returns an error, and when fn
// panics, in which case the panic goes on once the connection is released.
// When ctx is already bound to a transaction, fn joins it: the outermost call
// commits or rolls back.
//
// ctx is the caller's context; fn receives the context to pass to
// repositories. It returns the error of fn, or an error from starting or
// committing the transaction.
func (u *UnitOfWork) WithinTx(ctx context.Context, fn func(ctx context.Context) error) error {
	if _, ok := ctx.Value(txKey{}).(pgx.Tx); ok {
		return fn(ctx)
	}

	tx, err := u.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin transaction: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			// After an error or a panic; a canceled ctx closes the connection,
			// which rolls back on the server.
			_ = tx.Rollback(ctx)
		}
	}()

	if err := fn(context.WithValue(ctx, txKey{}, tx)); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		if errors.Is(err, pgx.ErrTxCommitRollback) {
			return fmt.Errorf("commit transaction: the transaction had failed and was rolled back: %w", err)
		}
		return fmt.Errorf("commit transaction: %w", err)
	}
	committed = true
	return nil
}

// Conn returns the transaction bound to ctx by WithinTx, or pool when there is
// none, so a repository takes part in its caller's transaction without
// knowing about it.
func Conn(ctx context.Context, pool *pgxpool.Pool) DBTX {
	if tx, ok := ctx.Value(txKey{}).(pgx.Tx); ok {
		return tx
	}
	return pool
}
