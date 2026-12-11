package jobs

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

// retried is one call to fakeStore.Retry.
type retried struct {
	job    domain.Job
	delay  time.Duration
	reason string
}

// failed is one call to fakeStore.Fail.
type failed struct {
	job    domain.Job
	reason string
}

// fakeStore is an in-memory domain.JobStore: Claim hands out the pending jobs
// in order, and the outcomes are recorded for the test to read.
type fakeStore struct {
	mu        sync.Mutex
	pending   []domain.Job
	claimErrs []error
	settleErr error

	claimKinds [][]domain.JobKind
	leases     []time.Duration
	completed  []domain.Job
	retried    []retried
	failed     []failed
}

// Claim returns the next queued claim error, else the next pending job.
func (s *fakeStore) Claim(_ context.Context, kinds []domain.JobKind, lease time.Duration) (domain.Job, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.claimKinds = append(s.claimKinds, slices.Clone(kinds))
	s.leases = append(s.leases, lease)
	if len(s.claimErrs) > 0 {
		err := s.claimErrs[0]
		s.claimErrs = s.claimErrs[1:]
		return domain.Job{}, false, err
	}
	if len(s.pending) == 0 {
		return domain.Job{}, false, nil
	}
	job := s.pending[0]
	s.pending = s.pending[1:]
	return job, true, nil
}

// Complete records job as done.
func (s *fakeStore) Complete(_ context.Context, job domain.Job) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.completed = append(s.completed, job)
	return s.settleErr
}

// Retry records job as retried.
func (s *fakeStore) Retry(_ context.Context, job domain.Job, delay time.Duration, reason string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.retried = append(s.retried, retried{job: job, delay: delay, reason: reason})
	return s.settleErr
}

// Fail records job as failed.
func (s *fakeStore) Fail(_ context.Context, job domain.Job, reason string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.failed = append(s.failed, failed{job: job, reason: reason})
	return s.settleErr
}

// settledCount returns the number of outcomes recorded.
func (s *fakeStore) settledCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.completed) + len(s.retried) + len(s.failed)
}

// syncBuffer is a bytes.Buffer safe for the concurrent writes of a logger.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

// Write appends p.
func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

// String returns what was written.
func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// fastOptions are options that keep the tests quick.
var fastOptions = Options{PollInterval: time.Millisecond, ShutdownGrace: time.Second}

// job returns a claimed job of kind "test.kind" at the given attempt.
func job(id string, attempt, maxAttempts int) domain.Job {
	return domain.Job{ID: domain.JobID(id), Kind: "test.kind", Payload: []byte(`{}`), Attempt: attempt, MaxAttempts: maxAttempts}
}

// newRunner returns a runner of store with handler for "test.kind", and the
// buffer its logs go to.
func newRunner(t *testing.T, store domain.JobStore, handler Handler, opts Options) (*Runner, *syncBuffer) {
	t.Helper()
	logs := &syncBuffer{}
	runner, err := NewRunner(store, map[domain.JobKind]Handler{"test.kind": handler}, slog.New(slog.NewTextHandler(logs, nil)), opts)
	if err != nil {
		t.Fatalf("NewRunner() error = %v", err)
	}
	return runner, logs
}

// runUntil runs runner until done reports true, then stops it and waits for
// Run to return. It fails t when either takes more than 5 seconds.
func runUntil(t *testing.T, runner *Runner, done func() bool) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	returned := make(chan struct{})
	go func() {
		defer close(returned)
		runner.Run(ctx)
	}()
	waitFor(t, done)
	cancel()
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatal("Run() did not return within 5s of the cancel")
	}
}

// waitFor polls cond until it reports true, failing t after 5 seconds.
func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("condition not met within 5s")
		}
		time.Sleep(time.Millisecond)
	}
}

func TestRunnerCompletesASuccessfulJob(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 1, 3)}}
	var got domain.Job
	runner, _ := newRunner(t, store, HandlerFunc(func(_ context.Context, j domain.Job) error {
		got = j
		return nil
	}), fastOptions)

	runUntil(t, runner, func() bool { return store.settledCount() == 1 })

	if got.ID != "a" || string(got.Payload) != `{}` {
		t.Errorf("handler got %+v, want job a with its payload", got)
	}
	if len(store.completed) != 1 || store.completed[0].ID != "a" {
		t.Errorf("completed = %+v, want job a", store.completed)
	}
}

func TestRunnerRetriesAFailedJobWithExponentialBackoff(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 1, 8), job("a", 2, 8), job("a", 3, 8), job("a", 4, 8), job("a", 7, 8)}}
	runner, logs := newRunner(t, store, HandlerFunc(func(context.Context, domain.Job) error {
		return errors.New("smtp: connection refused")
	}), Options{PollInterval: time.Millisecond, Concurrency: 1})

	runUntil(t, runner, func() bool { return store.settledCount() == 5 })

	want := []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute, 32 * time.Minute}
	if len(store.retried) != len(want) {
		t.Fatalf("retried %d times, want %d: %+v", len(store.retried), len(want), store.retried)
	}
	for i, r := range store.retried {
		if r.delay != want[i] || r.reason != "smtp: connection refused" {
			t.Errorf("try %d retried after %s with reason %q, want %s and the handler's error", r.job.Attempt, r.delay, r.reason, want[i])
		}
	}
	if len(store.failed) != 0 {
		t.Errorf("failed = %+v, want none before the last attempt", store.failed)
	}
	if !strings.Contains(logs.String(), "job failed, will retry") {
		t.Errorf("logs miss the retry warning:\n%s", logs)
	}
}

func TestRunnerFailsAJobOnItsLastAttempt(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 3, 3)}}
	runner, logs := newRunner(t, store, HandlerFunc(func(context.Context, domain.Job) error {
		return errors.New("webhook endpoint answered 500")
	}), fastOptions)

	runUntil(t, runner, func() bool { return store.settledCount() == 1 })

	if len(store.failed) != 1 || store.failed[0].reason != "webhook endpoint answered 500" {
		t.Errorf("failed = %+v, want job a with the handler's error", store.failed)
	}
	if len(store.retried) != 0 {
		t.Errorf("retried = %+v, want none after the last attempt", store.retried)
	}
	if !strings.Contains(logs.String(), "job failed for good") {
		t.Errorf("logs miss the failure:\n%s", logs)
	}
}

func TestRunnerFailsAJobWhoseLastAttemptWasCutShort(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 4, 3)}}
	var calls atomic.Int32
	runner, _ := newRunner(t, store, HandlerFunc(func(context.Context, domain.Job) error {
		calls.Add(1)
		return nil
	}), fastOptions)

	runUntil(t, runner, func() bool { return store.settledCount() == 1 })

	if calls.Load() != 0 {
		t.Errorf("handler called %d times, want 0: the job had no attempt left", calls.Load())
	}
	if len(store.failed) != 1 || store.failed[0].reason != reasonLeaseExpired {
		t.Errorf("failed = %+v, want job a with the expired-lease reason", store.failed)
	}
}

func TestRunnerRecoversFromAPanickingHandler(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 1, 3), job("b", 1, 3)}}
	runner, logs := newRunner(t, store, HandlerFunc(func(_ context.Context, j domain.Job) error {
		if j.ID == "a" {
			panic("nil map")
		}
		return nil
	}), Options{PollInterval: time.Millisecond, Concurrency: 1})

	runUntil(t, runner, func() bool { return store.settledCount() == 2 })

	if len(store.retried) != 1 || store.retried[0].job.ID != "a" || store.retried[0].reason != reasonPanic {
		t.Errorf("retried = %+v, want job a with the panic reason", store.retried)
	}
	if len(store.completed) != 1 || store.completed[0].ID != "b" {
		t.Errorf("completed = %+v, want job b: the runner must go on after a panic", store.completed)
	}
	if !strings.Contains(logs.String(), "job handler panicked") || !strings.Contains(logs.String(), "stack=") {
		t.Errorf("logs miss the panic and its stack:\n%s", logs)
	}
}

func TestRunnerClaimsItsKindsWithALeaseLongerThanTheJobTimeout(t *testing.T) {
	store := &fakeStore{}
	noop := HandlerFunc(func(context.Context, domain.Job) error { return nil })
	runner, err := NewRunner(store, map[domain.JobKind]Handler{"webhook.deliver": noop, "email.send": noop},
		slog.New(slog.NewTextHandler(io.Discard, nil)), Options{PollInterval: time.Millisecond, JobTimeout: 2 * time.Minute})
	if err != nil {
		t.Fatalf("NewRunner() error = %v", err)
	}

	runUntil(t, runner, func() bool {
		store.mu.Lock()
		defer store.mu.Unlock()
		return len(store.claimKinds) > 0
	})

	if got := store.claimKinds[0]; !slices.Equal(got, []domain.JobKind{"email.send", "webhook.deliver"}) {
		t.Errorf("claimed kinds = %v, want the registered kinds", got)
	}
	if got := store.leases[0]; got != 2*time.Minute+leaseMargin {
		t.Errorf("lease = %s, want the job timeout plus %s", got, leaseMargin)
	}
}

func TestRunnerBoundsTheJobTime(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 1, 3)}}
	var deadline time.Duration
	runner, _ := newRunner(t, store, HandlerFunc(func(ctx context.Context, _ domain.Job) error {
		d, ok := ctx.Deadline()
		if !ok {
			return errors.New("no deadline")
		}
		deadline = time.Until(d)
		return nil
	}), Options{PollInterval: time.Millisecond, JobTimeout: time.Minute})

	runUntil(t, runner, func() bool { return store.settledCount() == 1 })

	if deadline <= 0 || deadline > time.Minute {
		t.Errorf("handler deadline in %s, want within the 1m job timeout", deadline)
	}
}

func TestRunnerRunsAtMostConcurrencyJobsAtOnce(t *testing.T) {
	const jobs, concurrency = 12, 3
	store := &fakeStore{}
	for i := range jobs {
		store.pending = append(store.pending, job(fmt.Sprint(i), 1, 3))
	}
	var current, peak atomic.Int32
	runner, _ := newRunner(t, store, HandlerFunc(func(context.Context, domain.Job) error {
		n := current.Add(1)
		for {
			p := peak.Load()
			if n <= p || peak.CompareAndSwap(p, n) {
				break
			}
		}
		time.Sleep(5 * time.Millisecond)
		current.Add(-1)
		return nil
	}), Options{PollInterval: time.Millisecond, Concurrency: concurrency})

	runUntil(t, runner, func() bool { return store.settledCount() == jobs })

	if p := peak.Load(); p != concurrency {
		t.Errorf("peak of jobs at once = %d, want %d", p, concurrency)
	}
}

func TestRunnerLetsARunningJobFinishOnStop(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 1, 3)}}
	started := make(chan struct{})
	runner, _ := newRunner(t, store, HandlerFunc(func(ctx context.Context, _ domain.Job) error {
		close(started)
		time.Sleep(50 * time.Millisecond)
		return ctx.Err()
	}), Options{PollInterval: time.Millisecond, ShutdownGrace: 5 * time.Second})

	runUntil(t, runner, func() bool {
		select {
		case <-started:
			return true
		default:
			return false
		}
	})

	if len(store.completed) != 1 {
		t.Errorf("completed = %+v, want job a: a stop must let a running job finish within the grace", store.completed)
	}
}

func TestRunnerCancelsARunningJobAfterTheGrace(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 1, 3)}}
	started := make(chan struct{})
	runner, _ := newRunner(t, store, HandlerFunc(func(ctx context.Context, _ domain.Job) error {
		close(started)
		<-ctx.Done()
		return ctx.Err()
	}), Options{PollInterval: time.Millisecond, ShutdownGrace: 20 * time.Millisecond})

	runUntil(t, runner, func() bool {
		select {
		case <-started:
			return true
		default:
			return false
		}
	})

	if len(store.retried) != 1 || store.retried[0].reason != context.Canceled.Error() {
		t.Errorf("retried = %+v, want job a, canceled after the grace and recorded", store.retried)
	}
}

func TestRunnerGoesOnAfterAClaimError(t *testing.T) {
	store := &fakeStore{claimErrs: []error{errors.New("connection refused")}}
	runner, logs := newRunner(t, store, HandlerFunc(func(context.Context, domain.Job) error { return nil }), fastOptions)

	runUntil(t, runner, func() bool { return strings.Contains(logs.String(), "claim a job") })

	if !strings.Contains(logs.String(), "connection refused") {
		t.Errorf("logs miss the claim error:\n%s", logs)
	}
}

func TestRunnerLogsALostLease(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 1, 3)}, settleErr: fmt.Errorf("lease lost: %w", domain.ErrConflict)}
	runner, logs := newRunner(t, store, HandlerFunc(func(context.Context, domain.Job) error { return nil }), fastOptions)

	runUntil(t, runner, func() bool { return store.settledCount() == 1 })

	if !strings.Contains(logs.String(), "another instance took the job") {
		t.Errorf("logs miss the lost lease:\n%s", logs)
	}
}

func TestRunnerWithoutHandlersIsIdle(t *testing.T) {
	store := &fakeStore{}
	runner, err := NewRunner(store, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), Options{})
	if err != nil {
		t.Fatalf("NewRunner() error = %v", err)
	}

	returned := make(chan struct{})
	go func() {
		defer close(returned)
		runner.Run(context.Background())
	}()

	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatal("Run() without handlers did not return")
	}
	if len(store.claimKinds) != 0 {
		t.Errorf("Run() claimed %d times, want 0", len(store.claimKinds))
	}
}

func TestNewRunnerRefusesAnInvalidSetup(t *testing.T) {
	noop := HandlerFunc(func(context.Context, domain.Job) error { return nil })
	tests := []struct {
		name     string
		handlers map[domain.JobKind]Handler
		opts     Options
	}{
		{"invalid kind", map[domain.JobKind]Handler{"Email Send": noop}, Options{}},
		{"nil handler", map[domain.JobKind]Handler{"email.send": nil}, Options{}},
		{"negative concurrency", nil, Options{Concurrency: -1}},
		{"negative poll interval", nil, Options{PollInterval: -time.Second}},
		{"negative job timeout", nil, Options{JobTimeout: -time.Second}},
		{"backoff without a start", nil, Options{Backoff: Backoff{Max: time.Hour}}},
		{"backoff ending before its start", nil, Options{Backoff: Backoff{Base: time.Hour, Max: time.Minute}}},
		{"backoff over a day", nil, Options{Backoff: Backoff{Base: time.Minute, Max: 48 * time.Hour}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := NewRunner(&fakeStore{}, tt.handlers, slog.New(slog.NewTextHandler(io.Discard, nil)), tt.opts); err == nil {
				t.Error("NewRunner() error = nil, want an error")
			}
		})
	}
}

func TestRunnerStopsEvenWhenAJobIgnoresItsContext(t *testing.T) {
	store := &fakeStore{pending: []domain.Job{job("a", 1, 3)}}
	started := make(chan struct{})
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	runner, logs := newRunner(t, store, HandlerFunc(func(context.Context, domain.Job) error {
		close(started)
		<-release
		return nil
	}), Options{PollInterval: time.Millisecond, ShutdownGrace: 20 * time.Millisecond})
	runner.cancelWait = 20 * time.Millisecond

	runUntil(t, runner, func() bool {
		select {
		case <-started:
			return true
		default:
			return false
		}
	})

	if !strings.Contains(logs.String(), "jobs left running") {
		t.Errorf("logs miss the abandoned job:\n%s", logs)
	}
}
