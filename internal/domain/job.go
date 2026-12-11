package domain

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Background jobs run work outside the request that asks for it: emails,
// embeddings, webhooks, retention. They are stored in the database, so they
// survive restarts, and every instance runs them. A job runs at least once:
// after a crash it runs again, so its handler must be idempotent.

// Bounds of a job. The jobs migration states the same kind, dedupe key and
// attempt bounds in its CHECK constraints; the payload size is checked here
// only.
const (
	// MaxJobKindLength is the length of the longest job kind.
	MaxJobKindLength = 64
	// MaxJobPayloadBytes is the size of the largest payload, in bytes of
	// JSON. A payload holds IDs, so a few hundred bytes are enough; the bound
	// keeps any document or personal data from being copied into the queue.
	MaxJobPayloadBytes = 2048
	// MaxJobDedupeKeyLength is the length of the longest dedupe key, in bytes.
	MaxJobDedupeKeyLength = 200
	// DefaultJobMaxAttempts is the number of tries of a job that sets none.
	// With the runner's default backoff, the last try comes about an hour
	// after the first.
	DefaultJobMaxAttempts = 8
	// MaxJobAttempts is the largest number of tries a job may set.
	MaxJobAttempts = 100
)

// ErrInvalidJob reports a job that breaks the bounds above. Jobs are built
// by the code, not by clients, so it reveals a programming error.
var ErrInvalidJob = errors.New("invalid job")

// jobKindPattern is the form of a job kind: dot-separated lowercase words,
// such as "email.ticket_replied".
var jobKindPattern = regexp.MustCompile(`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$`)

// JobKind names a type of job, such as "email.ticket_replied". The runner
// sends each job to the handler registered for its kind.
type JobKind string

// Validate checks the kind's form and length. It returns an error wrapping
// ErrInvalidJob, or nil.
func (k JobKind) Validate() error {
	if len(k) > MaxJobKindLength || !jobKindPattern.MatchString(string(k)) {
		return fmt.Errorf("%w: kind %q must be dot-separated lowercase words of at most %d characters", ErrInvalidJob, k, MaxJobKindLength)
	}
	return nil
}

// JobID identifies a job: a UUID in its text form.
type JobID string

// NewJob is a job to add to the queue.
type NewJob struct {
	// Kind selects the handler.
	Kind JobKind
	// Payload is a JSON object that names what to work on, with IDs only,
	// never personal data: the handler reads the rest when it runs. Nil
	// means an empty object.
	Payload json.RawMessage
	// RunAt is the earliest time the job may run; zero means now.
	RunAt time.Time
	// DedupeKey, when set, makes the job a duplicate of any queued job of
	// the same kind with the same key: only the first is kept. For example,
	// the ticket ID groups the replies of the next two minutes in one email.
	DedupeKey string
	// MaxAttempts is the number of tries before the job is marked as
	// failed; zero means DefaultJobMaxAttempts.
	MaxAttempts int
}

// Validate checks the job against the bounds of the queue. It returns an
// error wrapping ErrInvalidJob that names the first broken bound, or nil.
func (j NewJob) Validate() error {
	if err := j.Kind.Validate(); err != nil {
		return err
	}
	if len(j.Payload) > MaxJobPayloadBytes {
		return fmt.Errorf("%w: %s: the payload is %d bytes, more than %d", ErrInvalidJob, j.Kind, len(j.Payload), MaxJobPayloadBytes)
	}
	if j.Payload != nil {
		trimmed := bytes.TrimSpace(j.Payload)
		if !json.Valid(trimmed) || len(trimmed) == 0 || trimmed[0] != '{' {
			return fmt.Errorf("%w: %s: the payload must be a JSON object", ErrInvalidJob, j.Kind)
		}
		// PostgreSQL refuses both in jsonb; refusing them here keeps the
		// caller's transaction from failing on its job.
		if !utf8.Valid(trimmed) || bytes.Contains(trimmed, []byte(`\u0000`)) {
			return fmt.Errorf("%w: %s: the payload must be valid UTF-8 without \\u0000", ErrInvalidJob, j.Kind)
		}
	}
	if len(j.DedupeKey) > MaxJobDedupeKeyLength || !utf8.ValidString(j.DedupeKey) || strings.ContainsRune(j.DedupeKey, 0) {
		return fmt.Errorf("%w: %s: the dedupe key must be valid UTF-8 of at most %d bytes, without NUL", ErrInvalidJob, j.Kind, MaxJobDedupeKeyLength)
	}
	if j.MaxAttempts < 0 || j.MaxAttempts > MaxJobAttempts {
		return fmt.Errorf("%w: %s: max attempts must be from 1 to %d, or 0 for the default", ErrInvalidJob, j.Kind, MaxJobAttempts)
	}
	return nil
}

// Job is a job an instance has claimed and runs under a lease.
type Job struct {
	// ID identifies the job.
	ID JobID
	// Kind selects the handler.
	Kind JobKind
	// Payload is the JSON object given when the job was added.
	Payload json.RawMessage
	// Attempt is the number of this try, from 1. It counts the tries that
	// an instance began, including one cut short by a crash.
	Attempt int
	// MaxAttempts is the number of tries before the job is marked as failed.
	MaxAttempts int
}

// JobQueue adds background jobs. Services use it to ask for work to be done
// later, outside the request.
type JobQueue interface {
	// Enqueue adds job. When ctx is bound to a transaction by
	// UnitOfWork.WithinTx, the job is written in that transaction: it is
	// saved with the caller's changes or not at all (transactional outbox).
	// When a queued job of the same kind has the same DedupeKey, nothing is
	// added.
	//
	// It returns an error wrapping ErrInvalidJob when job breaks a bound, or
	// the error of the storage.
	Enqueue(ctx context.Context, job NewJob) error
}

// JobStore hands due jobs to the job runner, one at a time and to one
// instance at a time, and records how each try ended.
//
// A claim gives the job a lease; until it expires, no other claim returns
// the job. When the lease expires, because the instance stopped or the job
// outlived it, the job is due again with its attempt counted. Complete, Retry
// and Fail act only while the claim is the job's latest one; after another
// instance claimed the job again, they return an error wrapping ErrConflict
// and change nothing.
type JobStore interface {
	// Claim takes the due job that has waited longest, among the given
	// kinds, counts one more attempt and leases it for lease.
	//
	// It returns the job and true, false when no job is due, or the error
	// of the storage.
	Claim(ctx context.Context, kinds []JobKind, lease time.Duration) (Job, bool, error)
	// Complete removes job, which succeeded.
	//
	// It returns an error wrapping ErrConflict when the lease was lost, or
	// the error of the storage.
	Complete(ctx context.Context, job Job) error
	// Retry queues job again to run after delay, and keeps reason as its
	// last error. When a queued job of the same kind has the same dedupe
	// key, that job will do the same work, so job is removed instead.
	//
	// It returns an error wrapping ErrConflict when the lease was lost, or
	// the error of the storage.
	Retry(ctx context.Context, job Job, delay time.Duration, reason string) error
	// Fail marks job as failed for good, with reason as its last error. A
	// failed job is kept for operators and never runs again.
	//
	// It returns an error wrapping ErrConflict when the lease was lost, or
	// the error of the storage.
	Fail(ctx context.Context, job Job, reason string) error
}
