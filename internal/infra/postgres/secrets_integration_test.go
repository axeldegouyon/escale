//go:build integration

package postgres

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

// errUnknownTestKey is what fakeResealer returns for a value it cannot open.
var errUnknownTestKey = errors.New("unknown test key")

// fakeResealer stands for a SecretBox whose current key writes the prefix
// "new:" and whose previous key wrote "old:". Any other value is unreadable.
type fakeResealer struct{}

// CurrentPrefix returns the prefix of the current key.
func (fakeResealer) CurrentPrefix() []byte { return []byte("new:") }

// Reseal swaps "old:" for "new:", or fails with errUnknownTestKey.
func (fakeResealer) Reseal(sealed domain.Encrypted) (domain.Encrypted, error) {
	rest, ok := bytes.CutPrefix(sealed, []byte("old:"))
	if !ok {
		return nil, errUnknownTestKey
	}
	return append([]byte("new:"), rest...), nil
}

// execSQL runs statements on the pool, failing t on an error.
func execSQL(t *testing.T, pool *pgxpool.Pool, statements ...string) {
	t.Helper()
	for _, sql := range statements {
		if _, err := pool.Exec(context.Background(), sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
}

// columnValues returns the values of a bytea column by id, as strings; NULL
// reads as "<null>".
func columnValues(t *testing.T, pool *pgxpool.Pool, query string) map[int]string {
	t.Helper()
	rows, err := pool.Query(context.Background(), query)
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	defer rows.Close()
	values := map[int]string{}
	for rows.Next() {
		var id int
		var value []byte
		if err := rows.Scan(&id, &value); err != nil {
			t.Fatalf("scan: %v", err)
		}
		if value == nil {
			values[id] = "<null>"
		} else {
			values[id] = string(value)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return values
}

func TestReencryptSecretsWithoutEncryptedColumns(t *testing.T) {
	pool := pgtest.NewPool(t)
	execSQL(t, pool, "CREATE TABLE notes (id int PRIMARY KEY, body text)")

	count, err := ReencryptSecrets(context.Background(), pool, fakeResealer{})

	if err != nil || count != 0 {
		t.Fatalf("ReencryptSecrets() = %d, %v; want 0, nil", count, err)
	}
}

// US-02: after a rotation, the secrets sealed with the previous key move to the new one.
func TestReencryptSecretsMovesOnlyTheValuesOfOtherKeys(t *testing.T) {
	pool := pgtest.NewPool(t)
	execSQL(t, pool,
		"CREATE TABLE providers (id int PRIMARY KEY, name text, api_key_encrypted bytea)",
		`INSERT INTO providers VALUES
			(1, 'a', 'old:alpha'),
			(2, 'b', 'new:bravo'),
			(3, 'c', NULL),
			(4, 'd', 'old:delta')`,
		"CREATE TABLE mailboxes (id int PRIMARY KEY, password_encrypted bytea NOT NULL)",
		"INSERT INTO mailboxes VALUES (1, 'old:echo')",
		"CREATE VIEW provider_keys AS SELECT id, api_key_encrypted AS key_encrypted FROM providers",
	)

	count, err := ReencryptSecrets(context.Background(), pool, fakeResealer{})
	if err != nil {
		t.Fatalf("ReencryptSecrets() error = %v", err)
	}

	if count != 3 {
		t.Errorf("ReencryptSecrets() = %d secrets, want 3", count)
	}
	providers := columnValues(t, pool, "SELECT id, api_key_encrypted FROM providers")
	want := map[int]string{1: "new:alpha", 2: "new:bravo", 3: "<null>", 4: "new:delta"}
	for id, value := range want {
		if providers[id] != value {
			t.Errorf("providers %d = %q, want %q", id, providers[id], value)
		}
	}
	if mailboxes := columnValues(t, pool, "SELECT id, password_encrypted FROM mailboxes"); mailboxes[1] != "new:echo" {
		t.Errorf("mailboxes 1 = %q, want new:echo", mailboxes[1])
	}

	again, err := ReencryptSecrets(context.Background(), pool, fakeResealer{})
	if err != nil || again != 0 {
		t.Errorf("second ReencryptSecrets() = %d, %v; want 0, nil", again, err)
	}
}

// US-02: a secret whose key is missing stops the startup, and nothing changes.
func TestReencryptSecretsFailsAsAWholeOnAnUnreadableSecret(t *testing.T) {
	pool := pgtest.NewPool(t)
	execSQL(t, pool,
		"CREATE TABLE a_providers (id int PRIMARY KEY, api_key_encrypted bytea)",
		"INSERT INTO a_providers VALUES (1, 'old:alpha')",
		"CREATE TABLE b_webhooks (id int PRIMARY KEY, signing_secret_encrypted bytea)",
		"INSERT INTO b_webhooks VALUES (1, 'lost:bravo')",
	)

	_, err := ReencryptSecrets(context.Background(), pool, fakeResealer{})

	if !errors.Is(err, errUnknownTestKey) {
		t.Fatalf("ReencryptSecrets() error = %v, want it to wrap the resealer's error", err)
	}
	if !strings.Contains(err.Error(), "b_webhooks.signing_secret_encrypted") {
		t.Errorf("ReencryptSecrets() error = %q, want it to name the column", err)
	}
	if strings.Contains(err.Error(), "bravo") {
		t.Errorf("ReencryptSecrets() error leaks the stored value: %q", err)
	}
	if got := columnValues(t, pool, "SELECT id, api_key_encrypted FROM a_providers"); got[1] != "old:alpha" {
		t.Errorf("a_providers 1 = %q after the failed run, want old:alpha (rolled back)", got[1])
	}
}

func TestReencryptSecretsRefusesAnEncryptedColumnThatIsNotBytea(t *testing.T) {
	pool := pgtest.NewPool(t)
	execSQL(t, pool, "CREATE TABLE settings (key text PRIMARY KEY, value_encrypted text)")

	_, err := ReencryptSecrets(context.Background(), pool, fakeResealer{})

	if err == nil || !strings.Contains(err.Error(), "settings.value_encrypted") || !strings.Contains(err.Error(), "bytea") {
		t.Fatalf("ReencryptSecrets() error = %v, want it to name the column and ask for bytea", err)
	}
}

func TestReencryptSecretsHandlesQuotedNames(t *testing.T) {
	pool := pgtest.NewPool(t)
	execSQL(t, pool,
		`CREATE TABLE "Odd ""Table""" (id int PRIMARY KEY, "token;_encrypted" bytea)`,
		`INSERT INTO "Odd ""Table""" VALUES (1, 'old:x')`,
	)

	count, err := ReencryptSecrets(context.Background(), pool, fakeResealer{})

	if err != nil || count != 1 {
		t.Fatalf("ReencryptSecrets() = %d, %v; want 1, nil", count, err)
	}
	if got := columnValues(t, pool, `SELECT id, "token;_encrypted" FROM "Odd ""Table"""`); got[1] != "new:x" {
		t.Errorf("value = %q, want new:x", got[1])
	}
}

// Instances that start together take turns: each secret is moved once.
func TestReencryptSecretsFromSeveralInstancesAtOnce(t *testing.T) {
	url := pgtest.NewDatabase(t)
	setup, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer setup.Close()
	execSQL(t, setup,
		"CREATE TABLE providers (id int PRIMARY KEY, api_key_encrypted bytea)",
		"INSERT INTO providers SELECT n, ('old:' || n)::bytea FROM generate_series(1, 50) AS n",
	)

	const instances = 3
	counts := make([]int, instances)
	errs := make([]error, instances)
	var wg sync.WaitGroup
	for i := range instances {
		wg.Go(func() {
			pool, err := pgxpool.New(context.Background(), url)
			if err != nil {
				errs[i] = err
				return
			}
			defer pool.Close()
			counts[i], errs[i] = ReencryptSecrets(context.Background(), pool, fakeResealer{})
		})
	}
	wg.Wait()

	total := 0
	for i := range instances {
		if errs[i] != nil {
			t.Errorf("instance %d: %v", i, errs[i])
		}
		total += counts[i]
	}
	if total != 50 {
		t.Errorf("the instances re-encrypted %d secrets in all, want 50", total)
	}
	if n := countRows(t, setup, "SELECT count(*) FROM providers WHERE substr(api_key_encrypted, 1, 4) = 'new:'"); n != 50 {
		t.Errorf("%d secrets use the current key, want 50", n)
	}
}

// Rows of two partitions can share a physical address: each keeps its own
// secret.
func TestReencryptSecretsKeepsPartitionsApart(t *testing.T) {
	pool := pgtest.NewPool(t)
	execSQL(t, pool,
		"CREATE TABLE webhooks (id int, region text, secret_encrypted bytea) PARTITION BY LIST (region)",
		"CREATE TABLE webhooks_eu PARTITION OF webhooks FOR VALUES IN ('eu')",
		"CREATE TABLE webhooks_us PARTITION OF webhooks FOR VALUES IN ('us')",
		"INSERT INTO webhooks VALUES (1, 'eu', 'old:europe'), (2, 'us', 'old:america')",
	)

	count, err := ReencryptSecrets(context.Background(), pool, fakeResealer{})

	if err != nil || count != 2 {
		t.Fatalf("ReencryptSecrets() = %d, %v; want 2, nil", count, err)
	}
	webhooks := columnValues(t, pool, "SELECT id, secret_encrypted FROM webhooks")
	if webhooks[1] != "new:europe" || webhooks[2] != "new:america" {
		t.Errorf("webhooks = %v, want each its own secret re-encrypted", webhooks)
	}
}

// A rotation over many secrets is sent in several batches and moves each of
// them once.
func TestReencryptSecretsMovesManySecrets(t *testing.T) {
	pool := pgtest.NewPool(t)
	rows := 2*reencryptBatchSize + 17
	execSQL(t, pool,
		"CREATE TABLE files (id bigint PRIMARY KEY, key_encrypted bytea NOT NULL)",
		fmt.Sprintf("INSERT INTO files SELECT g, convert_to('old:' || g, 'UTF8') FROM generate_series(1, %d) g", rows),
	)

	count, err := ReencryptSecrets(context.Background(), pool, fakeResealer{})

	if err != nil || count != rows {
		t.Fatalf("ReencryptSecrets() = %d, %v; want %d, nil", count, err, rows)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM files WHERE key_encrypted = convert_to('new:' || id, 'UTF8')"); n != rows {
		t.Errorf("%d secrets moved to the new key with their own value, want %d", n, rows)
	}
}
