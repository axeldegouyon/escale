package postgres

import (
	"context"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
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

// reencryptBatchSize is the number of updates sent to the server at once.
const reencryptBatchSize = 1000

// staleSecret is a sealed secret to re-encrypt, with the physical address of
// its row: the partition it lives in and its place there.
type staleSecret struct {
	tableOID uint32
	ctid     pgtype.TID
	sealed   []byte
}

// reencryptColumn re-encrypts the values of one column that the current key
// did not seal.
//
// Each row is updated by its physical address, which the server reaches
// directly: matching on the old value would scan the table once per row, and
// a rotation over many rows would then outlast the startup timeout. The rows
// are locked by the SELECT, so their addresses hold until the commit; the
// table OID keeps addresses apart across the partitions of a partitioned
// table.
//
// prefix begins every value sealed with the current key. It returns the
// number of rows updated, or an error naming the column.
func reencryptColumn(ctx context.Context, tx pgx.Tx, c encryptedColumn, prefix []byte, resealer SecretResealer) (int, error) {
	table := pgx.Identifier{c.table}.Sanitize()
	column := pgx.Identifier{c.column}.Sanitize()

	// Identifiers cannot be query parameters; they come from the catalog and
	// are quoted by pgx.Identifier.
	selectStale := fmt.Sprintf("SELECT tableoid, ctid, %[2]s FROM %[1]s WHERE %[2]s IS NOT NULL AND substr(%[2]s, 1, $1) <> $2 FOR UPDATE", table, column)
	update := fmt.Sprintf("UPDATE %[1]s SET %[2]s = $1 WHERE tableoid = $2 AND ctid = $3", table, column)

	rows, err := tx.Query(ctx, selectStale, len(prefix), prefix)
	if err != nil {
		return 0, fmt.Errorf("read the secrets of %s: %w", c, err)
	}
	stale, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (staleSecret, error) {
		var s staleSecret
		err := row.Scan(&s.tableOID, &s.ctid, &s.sealed)
		return s, err
	})
	if err != nil {
		return 0, fmt.Errorf("read the secrets of %s: %w", c, err)
	}

	count := 0
	for chunk := range slices.Chunk(stale, reencryptBatchSize) {
		batch := &pgx.Batch{}
		for _, s := range chunk {
			resealed, err := resealer.Reseal(s.sealed)
			if err != nil {
				return 0, fmt.Errorf("re-encrypt a secret of %s: %w", c, err)
			}
			batch.Queue(update, []byte(resealed), s.tableOID, s.ctid)
		}
		n, err := sendUpdates(ctx, tx, batch)
		if err != nil {
			return 0, fmt.Errorf("store the re-encrypted secrets of %s: %w", c, err)
		}
		count += n
	}
	return count, nil
}

// sendUpdates runs a batch of updates in one round trip.
//
// It returns the number of rows they updated, or the first error.
func sendUpdates(ctx context.Context, tx pgx.Tx, batch *pgx.Batch) (int, error) {
	results := tx.SendBatch(ctx, batch)
	count := 0
	for range batch.Len() {
		tag, err := results.Exec()
		if err != nil {
			_ = results.Close()
			return 0, err
		}
		count += int(tag.RowsAffected())
	}
	return count, results.Close()
}
