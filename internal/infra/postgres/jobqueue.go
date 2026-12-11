package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/axeldegouyon/escale/internal/domain"
	"github.com/axeldegouyon/escale/internal/infra/postgres/queries"
)

// maxJobErrorLength is the length of the longest last_error the jobs table
// accepts; a longer error is cut to it.
const maxJobErrorLength = 2000

// uniqueViolation is the SQLSTATE of a unique index violation.
const uniqueViolation = "23505"

// queuedDedupeKeyIndex is the unique index on (kind, dedupe_key) among the
// queued jobs.
const queuedDedupeKeyIndex = "jobs_queued_dedupe_key"

// emptyPayload is the payload of a job that sets none.
var emptyPayload = json.RawMessage(`{}`)

// JobQueue implements the domain.JobQueue and domain.JobStore ports with the
// jobs table. Each claim counts one more attempt, and Complete, Retry and
// Fail match the attempt as well as the job's ID: a claim whose lease
// expired and that another instance took again no longer matches, so a slow
// instance can neither remove nor overwrite the newer try.
type JobQueue struct {
	pool  *pgxpool.Pool
	clock domain.Clock
}

// The compiler checks that JobQueue implements the domain ports.
var (
	_ domain.JobQueue = (*JobQueue)(nil)
	_ domain.JobStore = (*JobQueue)(nil)
)

// NewJobQueue returns the job queue stored in pool's database.
//
// pool is the database. clock dates the jobs and their leases; every
// instance must use a clock in step with the others, such as the system
// clock synchronized by NTP, since a lease is a time.
func NewJobQueue(pool *pgxpool.Pool, clock domain.Clock) *JobQueue {
	return &JobQueue{pool: pool, clock: clock}
}

// Enqueue adds job, in the transaction bound to ctx when there is one, so
// the job is saved with the caller's changes or not at all. A queued job of
// the same kind with the same dedupe key keeps its place, and job is dropped.
//
// It returns an error wrapping domain.ErrInvalidJob when job breaks a bound,
// or the database error.
func (q *JobQueue) Enqueue(ctx context.Context, job domain.NewJob) error {
	if err := job.Validate(); err != nil {
		return err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return fmt.Errorf("enqueue %s: generate an ID: %w", job.Kind, err)
	}
	now := q.clock.Now()
	params := queries.InsertJobParams{
		ID:          id,
		Kind:        string(job.Kind),
		Payload:     job.Payload,
		RunAt:       job.RunAt,
		MaxAttempts: domain.DefaultJobMaxAttempts,
		Now:         now,
	}
	if params.Payload == nil {
		params.Payload = emptyPayload
	}
	if params.RunAt.IsZero() {
		params.RunAt = now
	}
	if job.MaxAttempts > 0 {
		params.MaxAttempts = int32(job.MaxAttempts) //nolint:gosec // G115: Validate bounds it to MaxJobAttempts.
	}
	if job.DedupeKey != "" {
		params.DedupeKey = &job.DedupeKey
	}

	if _, err := queries.New(Conn(ctx, q.pool)).InsertJob(ctx, params); err != nil {
		return fmt.Errorf("enqueue %s: %w", job.Kind, err)
	}
	return nil
}

// Claim takes the due job that has waited longest among kinds, counts one
// more attempt and leases it until lease from now. Jobs whose lease expired
// are due again. Claims made at the same time by other instances skip each
// other's jobs, so each job goes to one claim only.
//
// It returns the job and true, false when no job is due, or the database
// error.
func (q *JobQueue) Claim(ctx context.Context, kinds []domain.JobKind, lease time.Duration) (domain.Job, bool, error) {
	names := make([]string, len(kinds))
	for i, kind := range kinds {
		names[i] = string(kind)
	}
	now := q.clock.Now()
	row, err := queries.New(q.pool).ClaimJob(ctx, queries.ClaimJobParams{
		Kinds:       names,
		Now:         now,
		LockedUntil: now.Add(lease),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Job{}, false, nil
	}
	if err != nil {
		return domain.Job{}, false, fmt.Errorf("claim a job: %w", err)
	}
	return domain.Job{
		ID:          domain.JobID(row.ID.String()),
		Kind:        domain.JobKind(row.Kind),
		Payload:     row.Payload,
		Attempt:     int(row.Attempts),
		MaxAttempts: int(row.MaxAttempts),
	}, true, nil
}

// Complete removes job, which succeeded.
//
// It returns an error wrapping domain.ErrConflict when the claim is no longer
// the job's latest, or the database error.
func (q *JobQueue) Complete(ctx context.Context, job domain.Job) error {
	id, attempts, err := claimOf(job)
	if err != nil {
		return err
	}
	removed, err := queries.New(q.pool).DeleteJob(ctx, queries.DeleteJobParams{ID: id, Attempts: attempts})
	if err != nil {
		return fmt.Errorf("complete job %s: %w", job.ID, err)
	}
	return leaseHeld(job, removed)
}

// Retry queues job again to run after delay, with reason as its last error
// (see errorText). When a queued job of the same kind has the same dedupe
// key, that job does the same work, so job is removed instead.
//
// It returns an error wrapping domain.ErrConflict when the claim is no longer
// the job's latest, or the database error.
func (q *JobQueue) Retry(ctx context.Context, job domain.Job, delay time.Duration, reason string) error {
	id, attempts, err := claimOf(job)
	if err != nil {
		return err
	}
	now := q.clock.Now()
	db := queries.New(q.pool)
	requeued, err := db.RequeueJob(ctx, queries.RequeueJobParams{
		ID:        id,
		Attempts:  attempts,
		RunAt:     now.Add(delay),
		LastError: errorText(reason),
		Now:       now,
	})
	if isQueuedDuplicate(err) {
		removed, err := db.DeleteJob(ctx, queries.DeleteJobParams{ID: id, Attempts: attempts})
		if err != nil {
			return fmt.Errorf("remove job %s, superseded by a queued duplicate: %w", job.ID, err)
		}
		return leaseHeld(job, removed)
	}
	if err != nil {
		return fmt.Errorf("retry job %s: %w", job.ID, err)
	}
	return leaseHeld(job, requeued)
}

// Fail marks job as failed for good, with reason as its last error (see
// errorText). The job is kept and never claimed again.
//
// It returns an error wrapping domain.ErrConflict when the claim is no longer
// the job's latest, or the database error.
func (q *JobQueue) Fail(ctx context.Context, job domain.Job, reason string) error {
	id, attempts, err := claimOf(job)
	if err != nil {
		return err
	}
	failed, err := queries.New(q.pool).FailJob(ctx, queries.FailJobParams{
		ID:        id,
		Attempts:  attempts,
		LastError: errorText(reason),
		Now:       q.clock.Now(),
	})
	if err != nil {
		return fmt.Errorf("fail job %s: %w", job.ID, err)
	}
	return leaseHeld(job, failed)
}

// claimOf returns the key of job's claim: its ID and attempt count. It
// returns an error wrapping domain.ErrConflict when job cannot be a claim
// of this queue, so it matches no row.
func claimOf(job domain.Job) (uuid.UUID, int32, error) {
	id, err := uuid.Parse(string(job.ID))
	if err != nil || job.Attempt < 1 || job.Attempt > math.MaxInt32 {
		return uuid.UUID{}, 0, fmt.Errorf("job %q: not a claim of this queue: %w", job.ID, domain.ErrConflict)
	}
	return id, int32(job.Attempt), nil
}

// leaseHeld returns nil when the statement on job's claim changed a row, and
// an error wrapping domain.ErrConflict when it changed none: the lease
// expired and the job was claimed again, or it was already settled.
func leaseHeld(job domain.Job, rows int64) error {
	if rows == 0 {
		return fmt.Errorf("job %s, attempt %d: the lease was lost: %w", job.ID, job.Attempt, domain.ErrConflict)
	}
	return nil
}

// isQueuedDuplicate reports whether err is the violation of the unique index
// that allows one queued job per kind and dedupe key.
func isQueuedDuplicate(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == uniqueViolation && pgErr.ConstraintName == queuedDedupeKeyIndex
}

// errorText returns reason as the text column last_error accepts: valid
// UTF-8 without NUL bytes, which PostgreSQL refuses in text, cut to at most
// maxJobErrorLength characters on a character boundary.
func errorText(reason string) string {
	text := strings.ReplaceAll(strings.ToValidUTF8(reason, "\uFFFD"), "\x00", "")
	if utf8.RuneCountInString(text) <= maxJobErrorLength {
		return text
	}
	return string([]rune(text)[:maxJobErrorLength])
}
