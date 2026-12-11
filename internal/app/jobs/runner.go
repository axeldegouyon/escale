// Package jobs runs the background jobs of every module (US-06): emails,
// embeddings, webhooks, retention. Each instance runs a Runner; the job
// store hands each due job to one instance only, and the runner sends it to
// the handler registered for its kind, then completes it, retries it with
// exponential backoff, or marks it as failed once out of attempts.
//
// A job runs at least once, and again after a crash: handlers must be
// idempotent.
package jobs

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"runtime/debug"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/axeldegouyon/escale/internal/domain"
)

// Handler does the work of one kind of job (Command pattern).
type Handler interface {
	// Handle does the work job names, within ctx, which ends at the job's
	// timeout or when the runner stops for good. The work must be
	// idempotent: a job interrupted by a crash runs again.
	//
	// It returns nil when the work is done, or an error to try again later.
	// The error is logged and kept with the job, so it must not quote
	// personal data, the same rule as for logs. A handler that finds its
	// target gone, such as a deleted ticket, has nothing to do and returns
	// nil.
	Handle(ctx context.Context, job domain.Job) error
}

// HandlerFunc adapts a function to the Handler interface.
type HandlerFunc func(ctx context.Context, job domain.Job) error

// Handle calls f(ctx, job) and returns its error.
func (f HandlerFunc) Handle(ctx context.Context, job domain.Job) error {
	return f(ctx, job)
}

// Defaults of Options, applied to the fields left at zero.
const (
	DefaultConcurrency   = 4
	DefaultPollInterval  = time.Second
	DefaultJobTimeout    = 5 * time.Minute
	DefaultShutdownGrace = 10 * time.Second
)

const (
	// leaseMargin is how much longer a lease lasts than the job's timeout:
	// time to record the outcome, plus tolerance for clocks slightly out of
	// step between instances. A job is never claimed twice while it runs.
	leaseMargin = time.Minute
	// settleTimeout bounds the recording of a job's outcome, and how long a
	// stop waits for the jobs canceled at the end of the grace period.
	settleTimeout = 10 * time.Second
	// claimTimeout bounds one claim, so a database that stops answering
	// without closing the connection cannot stall the runner.
	claimTimeout = 10 * time.Second
	// claimErrorDelay is the shortest wait after a failed claim, so that a
	// database outage is not met with a flood of queries and logs.
	claimErrorDelay = 5 * time.Second
	// maxBackoff bounds Backoff.Max, so a misconfigured runner cannot park a
	// job for years.
	maxBackoff = 24 * time.Hour
)

// Reasons recorded with a job when its handler gave no error of its own.
const (
	reasonPanic        = "the job handler panicked"
	reasonLeaseExpired = "the lease expired during the last attempt: the instance stopped or the job outlived its timeout"
	reasonNoHandler    = "no handler is registered for this kind"
)

// Options tunes a Runner. A field left at zero takes its default.
type Options struct {
	// Concurrency is the most jobs the instance runs at once.
	Concurrency int
	// PollInterval is the wait before looking for due jobs again once none
	// was found.
	PollInterval time.Duration
	// JobTimeout bounds one try of a job. The lease lasts a minute more, so
	// no other instance claims a job while it runs.
	JobTimeout time.Duration
	// ShutdownGrace is how long running jobs may go on once the runner is
	// asked to stop; then their context is canceled.
	ShutdownGrace time.Duration
	// Backoff spaces the tries of a failing job; zero means DefaultBackoff.
	Backoff Backoff
}

// withDefaults returns o with each zero field set to its default.
func (o Options) withDefaults() Options {
	if o.Concurrency == 0 {
		o.Concurrency = DefaultConcurrency
	}
	if o.PollInterval == 0 {
		o.PollInterval = DefaultPollInterval
	}
	if o.JobTimeout == 0 {
		o.JobTimeout = DefaultJobTimeout
	}
	if o.ShutdownGrace == 0 {
		o.ShutdownGrace = DefaultShutdownGrace
	}
	if o.Backoff == (Backoff{}) {
		o.Backoff = DefaultBackoff
	}
	return o
}

// validate checks o once the defaults are applied. It returns an error
// naming the first invalid field, or nil.
func (o Options) validate() error {
	switch {
	case o.Concurrency < 1:
		return errors.New("concurrency must be at least 1")
	case o.PollInterval < 0, o.JobTimeout < 0, o.ShutdownGrace < 0:
		return errors.New("the poll interval, job timeout and shutdown grace must be positive")
	case o.Backoff.Base <= 0 || o.Backoff.Max < o.Backoff.Base || o.Backoff.Max > maxBackoff:
		return fmt.Errorf("the backoff must start above zero and end between its start and %s", maxBackoff)
	}
	return nil
}

// Runner claims due jobs and runs them with their handlers, a bounded number
// at a time (Command invoker). It is safe to run one Runner per instance:
// the store hands each job to one claim only.
type Runner struct {
	store    domain.JobStore
	handlers map[domain.JobKind]Handler
	kinds    []domain.JobKind
	logger   *slog.Logger
	opts     Options
	lease    time.Duration
	// cancelWait is how long a stop waits for the jobs canceled at the end
	// of the grace period; settleTimeout, shorter in tests.
	cancelWait time.Duration
}

// NewRunner returns a runner of the jobs in store.
//
// store hands out the jobs and records their outcome. handlers maps each job
// kind the runner takes to its handler; jobs of other kinds stay queued for
// an instance that knows them, such as a newer release during an upgrade.
// logger receives the outcome of failed tries and the runner's lifecycle.
// opts tunes the runner. It returns an error when a kind is invalid, a
// handler is nil, or an option is out of range.
func NewRunner(store domain.JobStore, handlers map[domain.JobKind]Handler, logger *slog.Logger, opts Options) (*Runner, error) {
	opts = opts.withDefaults()
	if err := opts.validate(); err != nil {
		return nil, fmt.Errorf("job runner options: %w", err)
	}
	own := make(map[domain.JobKind]Handler, len(handlers))
	kinds := make([]domain.JobKind, 0, len(handlers))
	for kind, handler := range handlers {
		if err := kind.Validate(); err != nil {
			return nil, fmt.Errorf("register a job handler: %w", err)
		}
		if handler == nil {
			return nil, fmt.Errorf("register a job handler: the handler of %s is nil", kind)
		}
		own[kind] = handler
		kinds = append(kinds, kind)
	}
	slices.Sort(kinds)
	return &Runner{
		store:      store,
		handlers:   own,
		kinds:      kinds,
		logger:     logger,
		opts:       opts,
		lease:      opts.JobTimeout + leaseMargin,
		cancelWait: settleTimeout,
	}, nil
}

// Run claims and runs due jobs until ctx is canceled, then waits for the
// running jobs: they get ShutdownGrace to finish before their context is
// canceled. A job that still runs 10 seconds later ignores its context:
// Run logs it and returns, and the job runs again elsewhere once its lease
// expires. It returns at once when no handler is registered.
//
// A failed claim, such as during a database outage, is logged and tried
// again after a pause; Run never gives up while ctx lasts.
func (r *Runner) Run(ctx context.Context) {
	if len(r.kinds) == 0 {
		r.logger.InfoContext(ctx, "job runner idle: no job handler is registered")
		return
	}
	r.logger.InfoContext(ctx, "job runner started", "kinds", len(r.kinds), "concurrency", r.opts.Concurrency)

	// Running jobs outlive ctx by the grace period, so a stop does not cut
	// short the work that is almost done.
	jobsCtx, cancelJobs := context.WithCancel(context.WithoutCancel(ctx))
	defer cancelJobs()
	var running sync.WaitGroup
	var inFlight atomic.Int64
	r.dispatch(ctx, jobsCtx, &running, &inFlight)

	finished := make(chan struct{})
	go func() {
		running.Wait()
		close(finished)
	}()
	grace := time.NewTimer(r.opts.ShutdownGrace)
	defer grace.Stop()
	select {
	case <-finished:
	case <-grace.C:
		cancelJobs()
		select {
		case <-finished:
		case <-time.After(r.cancelWait):
			r.logger.ErrorContext(ctx, "job runner stopped with jobs left running: their handlers ignore cancellation; the jobs run again once their lease expires",
				"jobs", inFlight.Load())
			return
		}
	}
	r.logger.InfoContext(ctx, "job runner stopped")
}

// dispatch claims jobs while a slot is free and runs each in a goroutine
// tracked by running, until ctx is canceled. One claim is made at a time,
// so an idle instance sends one query per poll interval.
//
// ctx stops the claims. jobsCtx is the parent context of the jobs.
// inFlight counts the jobs running.
func (r *Runner) dispatch(ctx, jobsCtx context.Context, running *sync.WaitGroup, inFlight *atomic.Int64) {
	slots := make(chan struct{}, r.opts.Concurrency)
	for {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			return
		}
		job, found, err := r.claim(ctx)
		if err != nil || !found {
			<-slots
			if ctx.Err() != nil {
				return
			}
			wait := r.opts.PollInterval
			if err != nil {
				r.logger.ErrorContext(ctx, "claim a job", "error", err)
				wait = max(wait, claimErrorDelay)
			}
			if !sleep(ctx, wait) {
				return
			}
			continue
		}
		inFlight.Add(1)
		running.Go(func() {
			defer func() {
				inFlight.Add(-1)
				<-slots
			}()
			r.process(jobsCtx, job)
		})
	}
}

// claim takes the next due job of the registered kinds within claimTimeout.
// It returns what JobStore.Claim returns.
func (r *Runner) claim(ctx context.Context) (domain.Job, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, claimTimeout)
	defer cancel()
	return r.store.Claim(ctx, r.kinds, r.lease)
}

// process runs one claimed job and records its outcome: done, to retry after
// a backoff, or failed once it has used its last attempt.
//
// ctx is the parent context of the job.
func (r *Runner) process(ctx context.Context, job domain.Job) {
	logger := r.logger.With("job_id", job.ID, "job_kind", job.Kind, "attempt", job.Attempt, "max_attempts", job.MaxAttempts)

	// A try beyond the last one means the last one was cut short and never
	// recorded: the job is out of attempts.
	if job.Attempt > job.MaxAttempts {
		logger.ErrorContext(ctx, "job failed for good", "reason", reasonLeaseExpired)
		r.settle(ctx, logger, func(ctx context.Context) error { return r.store.Fail(ctx, job, reasonLeaseExpired) })
		return
	}
	handler, ok := r.handlers[job.Kind]
	if !ok {
		// The store returns only the kinds asked for; this guards against a
		// store that breaks that contract.
		logger.ErrorContext(ctx, "job failed for good", "reason", reasonNoHandler)
		r.settle(ctx, logger, func(ctx context.Context) error { return r.store.Fail(ctx, job, reasonNoHandler) })
		return
	}

	started := time.Now()
	err := r.call(ctx, logger, handler, job)
	elapsed := time.Since(started)
	switch {
	case err == nil:
		logger.DebugContext(ctx, "job done", "duration", elapsed)
		r.settle(ctx, logger, func(ctx context.Context) error { return r.store.Complete(ctx, job) })
	case job.Attempt >= job.MaxAttempts:
		logger.ErrorContext(ctx, "job failed for good", "error", err, "duration", elapsed)
		r.settle(ctx, logger, func(ctx context.Context) error { return r.store.Fail(ctx, job, err.Error()) })
	default:
		delay := r.opts.Backoff.Delay(job.Attempt)
		logger.WarnContext(ctx, "job failed, will retry", "error", err, "duration", elapsed, "retry_in", delay)
		r.settle(ctx, logger, func(ctx context.Context) error { return r.store.Retry(ctx, job, delay, err.Error()) })
	}
}

// call runs handler on job within the job timeout, turning a panic into an
// error so that one faulty job cannot stop the instance.
//
// ctx is the parent context of the job. logger receives the panic and its
// stack trace. It returns the handler's error, or an error for a panic.
func (r *Runner) call(ctx context.Context, logger *slog.Logger, handler Handler, job domain.Job) (err error) {
	ctx, cancel := context.WithTimeout(ctx, r.opts.JobTimeout)
	defer cancel()
	defer func() {
		if recovered := recover(); recovered != nil {
			logger.ErrorContext(ctx, "job handler panicked", "panic", fmt.Sprint(recovered), "stack", string(debug.Stack()))
			err = errors.New(reasonPanic)
		}
	}()
	return handler.Handle(ctx, job)
}

// settle records a job's outcome with record, which gets its own short
// deadline: the outcome is recorded even when the job's context is canceled.
// A lost lease means another instance took the job again, which is logged as
// a warning; any other error is logged, and the job runs again once its
// lease expires.
//
// ctx is the parent context of the job. logger describes the job.
func (r *Runner) settle(ctx context.Context, logger *slog.Logger, record func(ctx context.Context) error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), settleTimeout)
	defer cancel()
	err := record(ctx)
	switch {
	case err == nil:
	case errors.Is(err, domain.ErrConflict):
		logger.WarnContext(ctx, "job outcome dropped: another instance took the job after its lease expired", "lease", r.lease)
	default:
		logger.ErrorContext(ctx, "record the job outcome; the job runs again once its lease expires", "error", err)
	}
}

// sleep waits for d or until ctx is canceled. It returns false when ctx was
// canceled.
func sleep(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-ctx.Done():
		return false
	}
}
