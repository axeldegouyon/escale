package domain

import "context"

// UnitOfWork runs several repository operations as one atomic change, such as
// a ticket, its chat link and its outbox jobs, which are saved together or not
// at all.
type UnitOfWork interface {
	// WithinTx calls fn with a context bound to one transaction; repositories
	// called with that context take part in it. The transaction commits when
	// fn returns nil and rolls back when fn returns an error or panics. A call
	// whose ctx is already bound to a transaction joins it instead of nesting.
	//
	// It returns the error of fn, or an error from starting or committing the
	// transaction.
	WithinTx(ctx context.Context, fn func(ctx context.Context) error) error
}
