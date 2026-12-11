-- Background jobs (US-06): emails, embeddings, webhooks and retention work,
-- retried with exponential backoff. The table is also the transactional
-- outbox: a service writes its jobs in the transaction of the change they
-- follow, so a change and its jobs are saved together or not at all.
--
-- A job is queued, then running while an instance holds its lease
-- (locked_until), then deleted once done. A job out of attempts is kept as
-- failed, with its last error, for operators to inspect.
CREATE TABLE jobs (
    id           uuid        PRIMARY KEY,
    kind         text        NOT NULL
                             CHECK (char_length(kind) <= 64 AND kind ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'),
    -- IDs only, never personal data: the payload names what to work on, and
    -- the handler reads the rest when it runs. Its size is bounded by the
    -- application (domain.MaxJobPayloadBytes), the only writer: PostgreSQL
    -- prints jsonb with added spaces and rewritten numbers, so a size check
    -- here would refuse payloads the application accepts.
    payload      jsonb       NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    status       text        NOT NULL CHECK (status IN ('queued', 'running', 'failed')),
    run_at       timestamptz NOT NULL,
    attempts     integer     NOT NULL CHECK (attempts >= 0),
    max_attempts integer     NOT NULL CHECK (max_attempts BETWEEN 1 AND 100),
    dedupe_key   text        CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
    locked_until timestamptz,
    last_error   text        CHECK (char_length(last_error) <= 2000),
    created_at   timestamptz NOT NULL,
    updated_at   timestamptz NOT NULL,
    -- Only a running job has a lease.
    CONSTRAINT jobs_lease_while_running CHECK ((status = 'running') = (locked_until IS NOT NULL))
);

-- Among queued jobs, one per kind and dedupe key: replies to a ticket within
-- two minutes share one email. A job without a key never conflicts.
CREATE UNIQUE INDEX jobs_queued_dedupe_key ON jobs (kind, dedupe_key) WHERE status = 'queued';

-- The two ways a job becomes due: its run time passes, or the lease of the
-- instance running it expires because that instance stopped.
CREATE INDEX jobs_queued_run_at ON jobs (run_at) WHERE status = 'queued';
CREATE INDEX jobs_running_locked_until ON jobs (locked_until) WHERE status = 'running';
