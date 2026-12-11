-- name: InsertJob :execrows
-- Adds a queued job, unless a queued job of the same kind has the same
-- dedupe key; returns 0 rows then.
INSERT INTO jobs (id, kind, payload, status, run_at, attempts, max_attempts, dedupe_key, created_at, updated_at)
VALUES (@id, @kind, @payload, 'queued', @run_at, 0, @max_attempts, sqlc.narg(dedupe_key), @now, @now)
ON CONFLICT (kind, dedupe_key) WHERE status = 'queued' DO NOTHING;

-- name: ClaimJob :one
-- Takes the due job that has waited longest, among the given kinds, and
-- leases it. SKIP LOCKED passes over the jobs other instances are claiming,
-- so each job goes to one instance only and no instance waits for another.
WITH next AS (
    SELECT id
    FROM jobs
    WHERE kind = ANY (@kinds::text[])
      AND ((status = 'queued' AND run_at <= @now) OR (status = 'running' AND locked_until <= @now))
    ORDER BY run_at, id
    LIMIT 1
    FOR UPDATE SKIP LOCKED
)
UPDATE jobs
SET status = 'running', attempts = jobs.attempts + 1, locked_until = @locked_until::timestamptz, updated_at = @now
FROM next
WHERE jobs.id = next.id
RETURNING jobs.id, jobs.kind, jobs.payload, jobs.attempts, jobs.max_attempts;

-- name: DeleteJob :execrows
-- Removes a running job: it succeeded, or a queued job will do its work.
DELETE FROM jobs
WHERE id = @id AND attempts = @attempts AND status = 'running';

-- name: RequeueJob :execrows
-- Queues a running job again after a failed try. Fails with a unique
-- violation when a queued job of the same kind has the same dedupe key.
UPDATE jobs
SET status = 'queued', run_at = @run_at, locked_until = NULL, last_error = @last_error::text, updated_at = @now
WHERE id = @id AND attempts = @attempts AND status = 'running';

-- name: FailJob :execrows
-- Marks a running job as failed for good; it is kept for operators.
UPDATE jobs
SET status = 'failed', locked_until = NULL, last_error = @last_error::text, updated_at = @now
WHERE id = @id AND attempts = @attempts AND status = 'running';
