//go:build integration

package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/testutil/fakeclock"
	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
	"github.com/axeldegouyon/escale/migrations"
)

// testLease is the lease of the claims in these tests.
const testLease = time.Minute

// jobRow is a row of the jobs table, as the tests read it.
type jobRow struct {
	kind        string
	payload     string
	status      string
	runAt       time.Time
	attempts    int
	maxAttempts int
	dedupeKey   *string
	lockedUntil *time.Time
	lastError   *string
}

// migratedPool returns a pool on a new database with every migration applied.
func migratedPool(t *testing.T, url string) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatalf("open a pool: %v", err)
	}
	t.Cleanup(pool.Close)
	if _, err := Migrate(context.Background(), pool, migrations.FS, discardLogger); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}
	return pool
}

// newJobQueue returns a job queue on a new, migrated database, its pool and
// its clock.
func newJobQueue(t *testing.T) (*JobQueue, *pgxpool.Pool, *fakeclock.Clock) {
	t.Helper()
	pool := migratedPool(t, pgtest.NewDatabase(t))
	clock := fakeclock.New(time.Date(2026, 12, 12, 9, 0, 0, 0, time.UTC))
	return NewJobQueue(pool, clock), pool, clock
}

// readJob returns the row of the job id, failing t when there is none.
func readJob(t *testing.T, pool *pgxpool.Pool, id domain.JobID) jobRow {
	t.Helper()
	var r jobRow
	err := pool.QueryRow(context.Background(), `SELECT kind, payload::text, status, run_at, attempts, max_attempts,
		dedupe_key, locked_until, last_error FROM jobs WHERE id = $1`, string(id)).
		Scan(&r.kind, &r.payload, &r.status, &r.runAt, &r.attempts, &r.maxAttempts, &r.dedupeKey, &r.lockedUntil, &r.lastError)
	if err != nil {
		t.Fatalf("read job %s: %v", id, err)
	}
	return r
}

// mustEnqueue adds job, failing t on error.
func mustEnqueue(t *testing.T, queue *JobQueue, job domain.NewJob) {
	t.Helper()
	if err := queue.Enqueue(context.Background(), job); err != nil {
		t.Fatalf("Enqueue(%+v) error = %v", job, err)
	}
}

// mustClaim claims a job of the given kinds, failing t when none is due.
func mustClaim(t *testing.T, queue *JobQueue, kinds ...domain.JobKind) domain.Job {
	t.Helper()
	job, found, err := queue.Claim(context.Background(), kinds, testLease)
	if err != nil || !found {
		t.Fatalf("Claim(%v) = %v, %v; want a job", kinds, found, err)
	}
	return job
}

// assertNothingDue fails t when a job of the given kinds is due.
func assertNothingDue(t *testing.T, queue *JobQueue, kinds ...domain.JobKind) {
	t.Helper()
	job, found, err := queue.Claim(context.Background(), kinds, testLease)
	if err != nil || found {
		t.Fatalf("Claim(%v) = %+v, %v, %v; want no job", kinds, job, found, err)
	}
}

func TestEnqueueStoresAJobThatClaimLeases(t *testing.T) {
	queue, pool, clock := newJobQueue(t)
	payload := json.RawMessage(`{"ticket_id": "0193c0de-0000-7000-8000-000000000001"}`)
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.ticket_replied", Payload: payload, DedupeKey: "ticket-1", MaxAttempts: 3})

	job := mustClaim(t, queue, "email.ticket_replied")

	if job.Kind != "email.ticket_replied" || job.Attempt != 1 || job.MaxAttempts != 3 {
		t.Errorf("claimed %+v, want attempt 1 of 3 of email.ticket_replied", job)
	}
	var got map[string]string
	if err := json.Unmarshal(job.Payload, &got); err != nil || got["ticket_id"] != "0193c0de-0000-7000-8000-000000000001" {
		t.Errorf("payload = %s, want the ticket ID", job.Payload)
	}
	row := readJob(t, pool, job.ID)
	if row.status != "running" || row.lockedUntil == nil || !row.lockedUntil.Equal(clock.Now().Add(testLease)) {
		t.Errorf("row = %+v, want running and leased until now + %s", row, testLease)
	}
	assertNothingDue(t, queue, "email.ticket_replied")
}

func TestEnqueueAppliesTheDefaults(t *testing.T) {
	queue, pool, clock := newJobQueue(t)
	mustEnqueue(t, queue, domain.NewJob{Kind: "retention.purge"})

	job := mustClaim(t, queue, "retention.purge")

	row := readJob(t, pool, job.ID)
	if row.payload != "{}" || row.maxAttempts != domain.DefaultJobMaxAttempts || !row.runAt.Equal(clock.Now()) || row.dedupeKey != nil {
		t.Errorf("row = %+v, want an empty payload, %d attempts, due now and no dedupe key", row, domain.DefaultJobMaxAttempts)
	}
}

func TestEnqueueRefusesAnInvalidJob(t *testing.T) {
	queue, pool, _ := newJobQueue(t)

	err := queue.Enqueue(context.Background(), domain.NewJob{Kind: "email", Payload: json.RawMessage(`["not", "an", "object"]`)})

	if !errors.Is(err, domain.ErrInvalidJob) {
		t.Fatalf("Enqueue() error = %v, want ErrInvalidJob", err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM jobs"); n != 0 {
		t.Errorf("jobs has %d rows, want 0", n)
	}
}

// Transactional outbox: a job is saved with the change it follows, or not at all.
func TestEnqueueJoinsTheCallersTransaction(t *testing.T) {
	queue, pool, _ := newJobQueue(t)
	uow := NewUnitOfWork(pool)
	errTicket := errors.New("ticket refused")

	err := uow.WithinTx(context.Background(), func(ctx context.Context) error {
		if err := queue.Enqueue(ctx, domain.NewJob{Kind: "email.ticket_created"}); err != nil {
			return err
		}
		return errTicket
	})
	if !errors.Is(err, errTicket) {
		t.Fatalf("WithinTx() error = %v, want the error of fn", err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM jobs"); n != 0 {
		t.Fatalf("jobs has %d rows after the rollback, want 0", n)
	}

	err = uow.WithinTx(context.Background(), func(ctx context.Context) error {
		return queue.Enqueue(ctx, domain.NewJob{Kind: "email.ticket_created"})
	})
	if err != nil {
		t.Fatalf("WithinTx() error = %v", err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM jobs"); n != 1 {
		t.Errorf("jobs has %d rows after the commit, want 1", n)
	}
}

func TestEnqueueDropsADuplicateOfAQueuedJob(t *testing.T) {
	queue, pool, clock := newJobQueue(t)
	firstRun := clock.Now().Add(2 * time.Minute)
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.ticket_replied", DedupeKey: "ticket-1", RunAt: firstRun})
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.ticket_replied", DedupeKey: "ticket-1", RunAt: clock.Now()})

	if n := countRows(t, pool, "SELECT count(*) FROM jobs"); n != 1 {
		t.Fatalf("jobs has %d rows, want 1: the second reply joins the queued email", n)
	}
	var runAt time.Time
	if err := pool.QueryRow(context.Background(), "SELECT run_at FROM jobs").Scan(&runAt); err != nil || !runAt.Equal(firstRun) {
		t.Errorf("run_at = %v, %v; want the first job's %v", runAt, err, firstRun)
	}

	mustEnqueue(t, queue, domain.NewJob{Kind: "webhook.deliver", DedupeKey: "ticket-1"})
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.ticket_replied"})
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.ticket_replied"})
	if n := countRows(t, pool, "SELECT count(*) FROM jobs"); n != 4 {
		t.Errorf("jobs has %d rows, want 4: another kind, or no key, is never a duplicate", n)
	}
}

func TestEnqueueQueuesAgainOnceTheJobRuns(t *testing.T) {
	queue, pool, clock := newJobQueue(t)
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.ticket_replied", DedupeKey: "ticket-1"})
	running := mustClaim(t, queue, "email.ticket_replied")

	mustEnqueue(t, queue, domain.NewJob{Kind: "email.ticket_replied", DedupeKey: "ticket-1", RunAt: clock.Now().Add(2 * time.Minute)})

	if n := countRows(t, pool, "SELECT count(*) FROM jobs WHERE status = 'queued'"); n != 1 {
		t.Fatalf("queued jobs = %d, want 1: a reply after the email started needs an email of its own", n)
	}

	// The running email fails: the queued one will send the same summary,
	// so the failed try is dropped instead of queued twice.
	if err := queue.Retry(context.Background(), running, 30*time.Second, "smtp: timeout"); err != nil {
		t.Fatalf("Retry() error = %v", err)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM jobs"); n != 1 {
		t.Errorf("jobs has %d rows, want 1: the retried job is superseded by the queued one", n)
	}
	if n := countRows(t, pool, "SELECT count(*) FROM jobs WHERE status = 'queued' AND attempts = 0"); n != 1 {
		t.Errorf("the queued duplicate is gone or changed")
	}
}

func TestClaimTakesOnlyDueJobsOfItsKindsOldestFirst(t *testing.T) {
	queue, _, clock := newJobQueue(t)
	now := clock.Now()
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.send", Payload: json.RawMessage(`{"n":"later"}`), RunAt: now.Add(time.Minute)})
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.send", Payload: json.RawMessage(`{"n":"second"}`), RunAt: now.Add(-time.Second)})
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.send", Payload: json.RawMessage(`{"n":"first"}`), RunAt: now.Add(-time.Minute)})
	mustEnqueue(t, queue, domain.NewJob{Kind: "webhook.deliver"})

	var order []string
	for range 2 {
		var p map[string]string
		_ = json.Unmarshal(mustClaim(t, queue, "email.send").Payload, &p)
		order = append(order, p["n"])
	}
	assertNothingDue(t, queue, "email.send")

	if fmt.Sprint(order) != "[first second]" {
		t.Errorf("claim order = %v, want [first second]", order)
	}
	assertNothingDue(t, queue)
	clock.Advance(time.Minute)
	mustClaim(t, queue, "email.send")
	mustClaim(t, queue, "webhook.deliver")
}

// US-06, second criterion: with three instances, each job is taken by one only.
func TestClaimGivesEachJobToOneInstance(t *testing.T) {
	const jobs, instances, workersPerInstance = 300, 3, 4
	url := pgtest.NewDatabase(t)
	clock := fakeclock.New(time.Date(2026, 12, 12, 9, 0, 0, 0, time.UTC))
	queues := make([]*JobQueue, instances)
	for i := range queues {
		queues[i] = NewJobQueue(migratedPool(t, url), clock)
	}
	for i := range jobs {
		mustEnqueue(t, queues[0], domain.NewJob{Kind: "email.send", Payload: json.RawMessage(fmt.Sprintf(`{"n":%d}`, i))})
	}

	var mu sync.Mutex
	claims := map[domain.JobID]int{}
	var wg sync.WaitGroup
	for _, queue := range queues {
		for range workersPerInstance {
			wg.Go(func() {
				for {
					job, found, err := queue.Claim(context.Background(), []domain.JobKind{"email.send"}, testLease)
					if err != nil {
						t.Errorf("Claim() error = %v", err)
						return
					}
					if !found {
						return
					}
					mu.Lock()
					claims[job.ID]++
					mu.Unlock()
					if err := queue.Complete(context.Background(), job); err != nil {
						t.Errorf("Complete() error = %v", err)
					}
				}
			})
		}
	}
	wg.Wait()

	if len(claims) != jobs {
		t.Errorf("%d jobs claimed, want %d", len(claims), jobs)
	}
	for id, n := range claims {
		if n != 1 {
			t.Errorf("job %s claimed %d times, want once", id, n)
		}
	}
	if n := countRows(t, queues[0].pool, "SELECT count(*) FROM jobs"); n != 0 {
		t.Errorf("jobs has %d rows, want 0: a completed job is deleted", n)
	}
}

func TestClaimTakesBackAJobWhoseLeaseExpired(t *testing.T) {
	queue, pool, clock := newJobQueue(t)
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.send"})
	first := mustClaim(t, queue, "email.send")

	clock.Advance(testLease - time.Second)
	assertNothingDue(t, queue, "email.send")
	clock.Advance(time.Second)
	second := mustClaim(t, queue, "email.send")

	if second.ID != first.ID || second.Attempt != 2 {
		t.Fatalf("second claim = %+v, want the same job at attempt 2", second)
	}
	// The first instance comes back late: its outcome must not overwrite the second try.
	if err := queue.Complete(context.Background(), first); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("Complete(first claim) = %v, want ErrConflict", err)
	}
	if err := queue.Retry(context.Background(), first, time.Second, "late"); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("Retry(first claim) = %v, want ErrConflict", err)
	}
	if err := queue.Fail(context.Background(), first, "late"); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("Fail(first claim) = %v, want ErrConflict", err)
	}
	if row := readJob(t, pool, first.ID); row.status != "running" || row.attempts != 2 || row.lastError != nil {
		t.Errorf("row = %+v, want the second try running and untouched", row)
	}
	if err := queue.Complete(context.Background(), second); err != nil {
		t.Errorf("Complete(second claim) = %v", err)
	}
}

func TestRetryQueuesTheJobAgainAfterTheDelay(t *testing.T) {
	queue, pool, clock := newJobQueue(t)
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.send", MaxAttempts: 3})
	job := mustClaim(t, queue, "email.send")

	if err := queue.Retry(context.Background(), job, 30*time.Second, "smtp: connection refused"); err != nil {
		t.Fatalf("Retry() error = %v", err)
	}

	row := readJob(t, pool, job.ID)
	if row.status != "queued" || row.lockedUntil != nil || !row.runAt.Equal(clock.Now().Add(30*time.Second)) ||
		row.lastError == nil || *row.lastError != "smtp: connection refused" {
		t.Errorf("row = %+v, want queued in 30s, without a lease, with the error", row)
	}
	clock.Advance(29 * time.Second)
	assertNothingDue(t, queue, "email.send")
	clock.Advance(time.Second)
	if again := mustClaim(t, queue, "email.send"); again.Attempt != 2 {
		t.Errorf("retried claim at attempt %d, want 2", again.Attempt)
	}
	if err := queue.Retry(context.Background(), job, time.Second, "twice"); !errors.Is(err, domain.ErrConflict) {
		t.Errorf("Retry() of a settled claim = %v, want ErrConflict", err)
	}
}

func TestFailKeepsTheJobAndNeverRunsItAgain(t *testing.T) {
	queue, pool, clock := newJobQueue(t)
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.send", DedupeKey: "ticket-1"})
	job := mustClaim(t, queue, "email.send")

	if err := queue.Fail(context.Background(), job, "mailbox does not exist"); err != nil {
		t.Fatalf("Fail() error = %v", err)
	}

	row := readJob(t, pool, job.ID)
	if row.status != "failed" || row.lockedUntil != nil || row.lastError == nil || *row.lastError != "mailbox does not exist" {
		t.Errorf("row = %+v, want failed with its error", row)
	}
	clock.Advance(24 * time.Hour)
	assertNothingDue(t, queue, "email.send")
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.send", DedupeKey: "ticket-1"})
	if n := countRows(t, pool, "SELECT count(*) FROM jobs"); n != 2 {
		t.Errorf("jobs has %d rows, want 2: a failed job does not block a new one", n)
	}
}

func TestTheStoredErrorIsValidTextOfBoundedLength(t *testing.T) {
	queue, pool, _ := newJobQueue(t)
	mustEnqueue(t, queue, domain.NewJob{Kind: "email.send"})
	job := mustClaim(t, queue, "email.send")
	reason := "bad\x00byte \xff " + strings.Repeat("é", 3000)

	if err := queue.Fail(context.Background(), job, reason); err != nil {
		t.Fatalf("Fail() error = %v", err)
	}

	stored := *readJob(t, pool, job.ID).lastError
	if n := utf8.RuneCountInString(stored); n != maxJobErrorLength || !utf8.ValidString(stored) || strings.ContainsRune(stored, 0) {
		t.Errorf("stored error has %d characters, valid UTF-8 %v; want %d valid characters without NUL", n, utf8.ValidString(stored), maxJobErrorLength)
	}
}

func TestSettlingAJobThatIsNotAClaimIsAConflict(t *testing.T) {
	queue, _, _ := newJobQueue(t)

	for _, job := range []domain.Job{
		{ID: "not-a-uuid", Attempt: 1},
		{ID: "0193c0de-0000-7000-8000-000000000001", Attempt: 0},
		{ID: "0193c0de-0000-7000-8000-000000000001", Attempt: 1},
	} {
		if err := queue.Complete(context.Background(), job); !errors.Is(err, domain.ErrConflict) {
			t.Errorf("Complete(%+v) = %v, want ErrConflict", job, err)
		}
	}
}

// The table's constraints are the last line of defense behind the code.
func TestTheJobsTableRefusesInvalidRows(t *testing.T) {
	_, pool, _ := newJobQueue(t)
	const insert = `INSERT INTO jobs (id, kind, payload, status, run_at, attempts, max_attempts, dedupe_key, locked_until, created_at, updated_at)
		VALUES ('0193c0de-0000-7000-8000-000000000001', $1, $2::jsonb, $3, now(), 0, $4, $5, $6, now(), now())`
	lease := time.Now().Add(time.Minute)
	tests := []struct {
		name string
		args []any
	}{
		{"unknown status", []any{"email.send", `{}`, "done", 3, nil, nil}},
		{"uppercase kind", []any{"Email", `{}`, "queued", 3, nil, nil}},
		{"array payload", []any{"email.send", `[]`, "queued", 3, nil, nil}},
		{"no attempt allowed", []any{"email.send", `{}`, "queued", 0, nil, nil}},
		{"empty dedupe key", []any{"email.send", `{}`, "queued", 3, "", nil}},
		{"running without a lease", []any{"email.send", `{}`, "running", 3, nil, nil}},
		{"queued with a lease", []any{"email.send", `{}`, "queued", 3, nil, lease}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := pool.Exec(context.Background(), insert, tt.args...); err == nil {
				t.Error("insert succeeded, want a constraint violation")
			}
		})
	}
}

func TestEnqueueAcceptsTheLargestPayloadTheDomainAllows(t *testing.T) {
	queue, _, _ := newJobQueue(t)
	var b strings.Builder
	b.WriteString("{")
	for i := 0; b.Len() < domain.MaxJobPayloadBytes-12; i++ {
		if i > 0 {
			b.WriteString(",")
		}
		fmt.Fprintf(&b, `"k%d":%d`, i, i)
	}
	b.WriteString("}")
	payload := json.RawMessage(b.String())

	if err := queue.Enqueue(context.Background(), domain.NewJob{Kind: "email.send", Payload: payload}); err != nil {
		t.Errorf("Enqueue() of a %d-byte payload = %v, want nil: the table must accept what the domain accepts", len(payload), err)
	}
}
