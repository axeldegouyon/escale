//go:build integration

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/app/jobs"
	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/infra/postgres"
	"github.com/axeldegouyon/escale/internal/testutil/fakeclock"
	"github.com/axeldegouyon/escale/internal/testutil/pgtest"
	"github.com/axeldegouyon/escale/migrations"
)

// testJobKind is the kind of the jobs of these tests.
const testJobKind domain.JobKind = "test.work"

// instancePool returns a pool on the database at url, migrated, as one
// Escale instance would hold.
func instancePool(t *testing.T, url string) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatalf("open a pool: %v", err)
	}
	t.Cleanup(pool.Close)
	if _, err := postgres.Migrate(context.Background(), pool, migrations.FS, slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatalf("Migrate() error = %v", err)
	}
	return pool
}

// startRunner runs a job runner on queue with handler for testJobKind until
// t ends.
func startRunner(t *testing.T, queue *postgres.JobQueue, handler jobs.Handler) {
	t.Helper()
	runner, err := jobs.NewRunner(queue, map[domain.JobKind]jobs.Handler{testJobKind: handler},
		slog.New(slog.NewTextHandler(io.Discard, nil)), jobs.Options{PollInterval: 5 * time.Millisecond})
	if err != nil {
		t.Fatalf("NewRunner() error = %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		runner.Run(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		<-done
	})
}

// waitUntil polls cond every 10 ms, failing t with what when it is not true
// within 30 seconds.
func waitUntil(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("not within 30s: %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// US-06, second criterion: given three instances, when jobs run, then each
// job is taken by one instance only.
func TestThreeInstancesRunEachJobOnce(t *testing.T) {
	const jobCount = 150
	url := pgtest.NewDatabase(t)
	clock := fakeclock.New(time.Now())

	var mu sync.Mutex
	runs := map[string][]int{}
	for instance := range 3 {
		queue := postgres.NewJobQueue(instancePool(t, url), clock)
		startRunner(t, queue, jobs.HandlerFunc(func(_ context.Context, job domain.Job) error {
			var payload struct{ N string }
			if err := json.Unmarshal(job.Payload, &payload); err != nil {
				return err
			}
			mu.Lock()
			runs[payload.N] = append(runs[payload.N], instance)
			mu.Unlock()
			return nil
		}))
	}

	producer := postgres.NewJobQueue(instancePool(t, url), clock)
	for i := range jobCount {
		job := domain.NewJob{Kind: testJobKind, Payload: json.RawMessage(fmt.Sprintf(`{"n":"%d"}`, i))}
		if err := producer.Enqueue(context.Background(), job); err != nil {
			t.Fatalf("Enqueue() error = %v", err)
		}
	}
	pool := instancePool(t, url)
	waitUntil(t, "every job done and deleted", func() bool {
		var left int
		_ = pool.QueryRow(context.Background(), "SELECT count(*) FROM jobs").Scan(&left)
		return left == 0
	})

	mu.Lock()
	defer mu.Unlock()
	if len(runs) != jobCount {
		t.Errorf("%d jobs ran, want %d", len(runs), jobCount)
	}
	instancesUsed := map[int]bool{}
	for n, by := range runs {
		if len(by) != 1 {
			t.Errorf("job %s ran %d times, by instances %v; want once", n, len(by), by)
		}
		for _, instance := range by {
			instancesUsed[instance] = true
		}
	}
	if len(instancesUsed) < 2 {
		t.Logf("only instances %v took jobs: the run did not overlap much", instancesUsed)
	}
}

// US-06, first criterion: given a job that fails, when it is retried, then it
// waits with exponential backoff and stops after a set number of tries,
// marked as failed.
func TestAFailingJobBacksOffThenFails(t *testing.T) {
	const maxAttempts = 4
	pool := instancePool(t, pgtest.NewDatabase(t))
	clock := fakeclock.New(time.Now())
	queue := postgres.NewJobQueue(pool, clock)
	var mu sync.Mutex
	tries := 0
	startRunner(t, queue, jobs.HandlerFunc(func(context.Context, domain.Job) error {
		mu.Lock()
		tries++
		mu.Unlock()
		return errors.New("smtp: 421 service not available")
	}))

	if err := queue.Enqueue(context.Background(), domain.NewJob{Kind: testJobKind, MaxAttempts: maxAttempts}); err != nil {
		t.Fatalf("Enqueue() error = %v", err)
	}

	var status string
	var attempts int
	var runAt time.Time
	var lastError *string
	read := func() {
		err := pool.QueryRow(context.Background(), "SELECT status, attempts, run_at, last_error FROM jobs").
			Scan(&status, &attempts, &runAt, &lastError)
		if err != nil {
			t.Fatalf("read the job: %v", err)
		}
	}
	for attempt := 1; attempt < maxAttempts; attempt++ {
		waitUntil(t, fmt.Sprintf("try %d failed and queued again", attempt), func() bool {
			read()
			return status == "queued" && attempts == attempt
		})
		want := jobs.DefaultBackoff.Delay(attempt)
		if wait := runAt.Sub(clock.Now()); wait != want {
			t.Errorf("after try %d the job waits %s, want %s", attempt, wait, want)
		}
		if lastError == nil || *lastError != "smtp: 421 service not available" {
			t.Errorf("last error after try %d = %v, want the handler's error", attempt, lastError)
		}
		// Not due before its time.
		time.Sleep(50 * time.Millisecond)
		mu.Lock()
		if tries != attempt {
			t.Errorf("%d tries before the backoff ended, want %d", tries, attempt)
		}
		mu.Unlock()
		clock.Advance(want)
	}

	waitUntil(t, "the job marked as failed", func() bool {
		read()
		return status == "failed"
	})
	if attempts != maxAttempts || lastError == nil || *lastError != "smtp: 421 service not available" {
		t.Errorf("failed job: %d attempts, last error %v; want %d and the handler's error", attempts, lastError, maxAttempts)
	}
	clock.Advance(24 * time.Hour)
	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if tries != maxAttempts {
		t.Errorf("handler tried %d times, want %d: a failed job never runs again", tries, maxAttempts)
	}
}
