package postgres

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
)

// EncryptedColumnSuffix ends the name of every column that holds sealed
// secrets, such as api_key_encrypted. ReencryptSecrets finds the columns by
// this name alone, so a secret stored in a column without it would never be
// re-encrypted after a master key rotation.
const EncryptedColumnSuffix = "_encrypted"

// findEncryptedColumns lists the columns of the current schema's tables whose
// name ends with $1, with their type. Views and partitions are left out: a
// view holds no data, and a partitioned table is updated through its parent.
const findEncryptedColumns = `SELECT c.relname, a.attname, format_type(a.atttypid, a.atttypmod)
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
WHERE c.relnamespace = (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = current_schema())
  AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND a.attnum > 0 AND NOT a.attisdropped
  AND right(a.attname::text, length($1::text)) = $1::text
ORDER BY c.relname, a.attname`

// SecretResealer moves sealed secrets to the current master key.
// aesgcm.SecretBox implements it.
type SecretResealer interface {
	// CurrentPrefix returns the bytes that begin every value sealed with the
	// current master key.
	CurrentPrefix() []byte
	// Reseal decrypts sealed and encrypts its plaintext with the current
	// master key. It returns the new value, or an error when sealed cannot be
	// opened, such as when its key is not configured.
	Reseal(sealed domain.Encrypted) (domain.Encrypted, error)
}

// encryptedColumn is a table column that holds sealed secrets.
type encryptedColumn struct {
	table  string
	column string
}

// String returns the column as table.column, for messages.
func (c encryptedColumn) String() string {
	return c.table + "." + c.column
}

// ReencryptSecrets re-encrypts with the current master key every stored
// secret that another key sealed, so that once a rotation is done the
// previous keys can be removed. It runs at startup, after Migrate.
//
// It visits every column named with EncryptedColumnSuffix, all in one
// transaction under the startup lock: either every secret is moved or none
// is. A value already sealed with the current key is neither read nor
// locked, so a run with nothing to do stays cheap.
//
// ctx bounds the run. pool is the database. resealer holds the current and
// previous master keys. It returns the number of secrets re-encrypted, or an
// error naming the column of a secret that cannot be opened (its master key
// is missing from the configuration, or the value is corrupt) or of a column
// that is not bytea.
func ReencryptSecrets(ctx context.Context, pool *pgxpool.Pool, resealer SecretResealer) (int, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("begin the re-encryption transaction: %w", err)
	}
	// Rolls back on every early return; it has no effect after Commit.
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", startupLockKey); err != nil {
		return 0, fmt.Errorf("take the startup lock: %w", err)
	}
	columns, err := encryptedColumns(ctx, tx)
	if err != nil {
		return 0, err
	}
	prefix := resealer.CurrentPrefix()
	count := 0
	for _, column := range columns {
		n, err := reencryptColumn(ctx, tx, column, prefix, resealer)
		if err != nil {
			return 0, err
		}
		count += n
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, fmt.Errorf("commit the re-encrypted secrets: %w", err)
	}
	return count, nil
}

// encryptedColumns returns the columns named with EncryptedColumnSuffix in
// the tables of the current schema.
//
// It returns an error when the catalog cannot be read, or when such a column
// is not of type bytea, the only type that holds a sealed value unchanged.
func encryptedColumns(ctx context.Context, tx pgx.Tx) ([]encryptedColumn, error) {
	rows, err := tx.Query(ctx, findEncryptedColumns, EncryptedColumnSuffix)
	if err != nil {
		return nil, fmt.Errorf("list the encrypted columns: %w", err)
	}
	var columns []encryptedColumn
	var column encryptedColumn
	var dataType string
	if _, err := pgx.ForEachRow(rows, []any{&column.table, &column.column, &dataType}, func() error {
		if dataType != "bytea" {
			return fmt.Errorf("column %s ends with %s but is of type %s: a sealed secret needs a bytea column", column, EncryptedColumnSuffix, dataType)
		}
		columns = append(columns, column)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("list the encrypted columns: %w", err)
	}
	return columns, nil
}

// reencryptColumn re-encrypts the values of one column that the current key
// did not seal.
//
// prefix begins every value sealed with the current key. It returns the
// number of rows updated, or an error naming the column.
func reencryptColumn(ctx context.Context, tx pgx.Tx, c encryptedColumn, prefix []byte, resealer SecretResealer) (int, error) {
	table := pgx.Identifier{c.table}.Sanitize()
	column := pgx.Identifier{c.column}.Sanitize()

	// Identifiers cannot be query parameters; they come from the catalog and
	// are quoted by pgx.Identifier.
	selectStale := fmt.Sprintf("SELECT %[2]s FROM %[1]s WHERE %[2]s IS NOT NULL AND substr(%[2]s, 1, $1) <> $2 FOR UPDATE", table, column)
	update := fmt.Sprintf("UPDATE %[1]s SET %[2]s = $1 WHERE %[2]s = $2", table, column)

	rows, err := tx.Query(ctx, selectStale, len(prefix), prefix)
	if err != nil {
		return 0, fmt.Errorf("read the secrets of %s: %w", c, err)
	}
	stale, err := pgx.CollectRows(rows, pgx.RowTo[[]byte])
	if err != nil {
		return 0, fmt.Errorf("read the secrets of %s: %w", c, err)
	}

	count := 0
	for _, sealed := range stale {
		resealed, err := resealer.Reseal(sealed)
		if err != nil {
			return 0, fmt.Errorf("re-encrypt a secret of %s: %w", c, err)
		}
		tag, err := tx.Exec(ctx, update, []byte(resealed), sealed)
		if err != nil {
			return 0, fmt.Errorf("store a re-encrypted secret of %s: %w", c, err)
		}
		count += int(tag.RowsAffected())
	}
	return count, nil
}
