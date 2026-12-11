//go:build integration

package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
)

// listRows reads one page of the rows table, newest first, as a repository
// would: one row more than the limit, after the cursor's sort key.
func listRows(ctx context.Context, pool *pgxpool.Pool, page domain.PageRequest) (domain.Page[rowKey], error) {
	query := "SELECT created_at, id FROM rows ORDER BY created_at DESC, id DESC LIMIT $1"
	args := []any{page.Limit + 1}
	if page.Cursor != "" {
		var after rowKey
		if err := decodeCursor(page.Cursor, &after); err != nil {
			return domain.Page[rowKey]{}, err
		}
		query = "SELECT created_at, id FROM rows WHERE (created_at, id) < ($2, $3) ORDER BY created_at DESC, id DESC LIMIT $1"
		args = append(args, after.CreatedAt, after.ID)
	}
	rows, err := pool.Query(ctx, query, args...)
	if err != nil {
		return domain.Page[rowKey]{}, err
	}
	found, err := pgx.CollectRows(rows, pgx.RowToStructByPos[rowKey])
	if err != nil {
		return domain.Page[rowKey]{}, err
	}
	return pageOf(found, page.Limit, func(r rowKey) any { return r })
}

// A list read page by page returns every row once, in order, even when rows
// share a timestamp and when rows are added between two pages.
func TestKeysetPagesCoverEveryRowOnce(t *testing.T) {
	ctx := context.Background()
	pool := pgtest.NewPool(t)
	start := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	if _, err := pool.Exec(ctx, `CREATE TABLE rows (id bigint PRIMARY KEY, created_at timestamptz NOT NULL)`); err != nil {
		t.Fatalf("create table: %v", err)
	}
	// Seven rows, three of them at the same instant.
	for id, offset := range []time.Duration{0, time.Minute, time.Minute, time.Minute, 2 * time.Minute, 3 * time.Minute, 4 * time.Minute} {
		if _, err := pool.Exec(ctx, "INSERT INTO rows (id, created_at) VALUES ($1, $2)", id+1, start.Add(offset)); err != nil {
			t.Fatalf("insert: %v", err)
		}
	}

	var seen []int64
	cursor := domain.Cursor("")
	for pages := 0; ; pages++ {
		if pages > 5 {
			t.Fatal("pagination does not end")
		}
		limit := 3
		request, err := domain.NewPageRequest(string(cursor), &limit)
		if err != nil {
			t.Fatalf("NewPageRequest() error = %v", err)
		}
		page, err := listRows(ctx, pool, request)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		for _, row := range page.Items {
			seen = append(seen, row.ID)
		}
		if pages == 0 {
			// A newer row, added while the client reads, belongs before the
			// pages already read and never shifts the next ones.
			if _, err := pool.Exec(ctx, "INSERT INTO rows (id, created_at) VALUES (8, $1)", start.Add(time.Hour)); err != nil {
				t.Fatalf("insert: %v", err)
			}
		}
		if page.Next == "" {
			break
		}
		cursor = page.Next
	}

	want := []int64{7, 6, 5, 4, 3, 2, 1}
	if len(seen) != len(want) {
		t.Fatalf("rows read = %v, want %v", seen, want)
	}
	for i := range want {
		if seen[i] != want[i] {
			t.Fatalf("rows read = %v, want %v", seen, want)
		}
	}
}
