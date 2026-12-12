-- Escale's schema.
--
-- Until the first release this is the only migration, and each story edits
-- it in place: a development database is recreated after it changes (see
-- migrations.go). The tables follow the logical data model and the
-- conventions of docs/database.md, and each comes with the story that first
-- uses it.

-- =====================================================================
-- Extensions
-- =====================================================================

-- pgvector stores the embeddings of the knowledge search (US-16).
-- It is not a trusted extension: only a superuser can create it, so it is
-- created once at install time (deploy/postgres/initdb does it for Docker
-- Compose) and Escale's own role stays without superuser rights. This
-- statement then does nothing; on a database where the extension is missing,
-- it stops the first start with a clear error.
CREATE EXTENSION IF NOT EXISTS vector;

-- =====================================================================
-- Background jobs (US-06)
-- =====================================================================

-- Emails, embeddings, webhooks and retention work, retried with exponential
-- backoff. The table is also the transactional outbox: a service writes its
-- jobs in the transaction of the change they follow, so a change and its jobs
-- are saved together or not at all.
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

-- =====================================================================
-- Staff accounts, roles and sessions (US-08)
-- =====================================================================

-- The two domains below are the one rule for every email address and
-- language code of the schema (docs/database.md).
CREATE DOMAIN email_address AS text
    CHECK (char_length(VALUE) BETWEEN 3 AND 254 AND VALUE = lower(VALUE) AND VALUE ~ '^[^@\s]+@[^@\s]+$');

-- An ISO 639-1 code, such as en or fr.
CREATE DOMAIN language_code AS text
    CHECK (VALUE ~ '^[a-z]{2}$');

-- A member of the support team. An account without a password waits for its
-- invitation (or, for the first administrator, its setup link) to be
-- accepted; until then nobody can sign in with it. The two-factor columns
-- come with US-09.
CREATE TABLE staff_users (
    id                  uuid          PRIMARY KEY,
    email               email_address NOT NULL,
    name                text          NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    role                text          NOT NULL CHECK (role IN ('admin', 'agent')),
    language            language_code NOT NULL,
    -- Argon2id, in the PHC string format, which names its parameters.
    password_hash       text          CHECK (char_length(password_hash) <= 200),
    active              boolean       NOT NULL,
    -- Consecutive failed sign-ins; from the fifth, each one makes the account
    -- wait until locked_until before the next attempt.
    failed_logins       integer       NOT NULL CHECK (failed_logins >= 0),
    locked_until        timestamptz,
    password_changed_at timestamptz,
    last_login_at       timestamptz,
    created_at          timestamptz   NOT NULL,
    updated_at          timestamptz   NOT NULL,
    CONSTRAINT staff_users_email_key UNIQUE (email)
);

-- The refresh tokens of staff sessions; US-10 adds those of customers. A
-- refresh replaces the token with a new row of the same family and revokes
-- the old one, so presenting a replaced token again reveals a stolen copy and
-- revokes the whole family. Access tokens are signed and never stored.
CREATE TABLE sessions (
    id                 uuid        PRIMARY KEY,
    staff_id           uuid        NOT NULL REFERENCES staff_users (id) ON DELETE CASCADE,
    -- SHA-256 of the token.
    refresh_token_hash bytea       NOT NULL CHECK (octet_length(refresh_token_hash) = 32),
    family_id          uuid        NOT NULL,
    -- When the sign-in began, copied by each refresh: no refresh token of
    -- the family expires more than 30 days after it.
    signed_in_at       timestamptz NOT NULL,
    expires_at         timestamptz NOT NULL,
    -- When a refresh replaced the token; null when it was revoked otherwise,
    -- by a sign-out, a password change or a deactivation.
    replaced_at        timestamptz,
    revoked_at         timestamptz,
    created_at         timestamptz NOT NULL,
    CONSTRAINT sessions_refresh_token_hash_key UNIQUE (refresh_token_hash),
    CONSTRAINT sessions_signed_in_before_created CHECK (signed_in_at <= created_at),
    CONSTRAINT sessions_replaced_is_revoked CHECK (replaced_at IS NULL OR revoked_at IS NOT NULL)
);

CREATE INDEX sessions_staff_id ON sessions (staff_id);
-- A sign-in has one live refresh token at a time. The index also finds it
-- at every request without reading the family's replaced tokens, which
-- stay until they expire so that their reuse is detected.
CREATE UNIQUE INDEX sessions_live_family_id ON sessions (family_id) WHERE revoked_at IS NULL;

-- Single-use links: the setup link of the first administrator and staff
-- invitations. US-39 adds the announcement subscription confirmations.
CREATE TABLE one_time_tokens (
    id         uuid        PRIMARY KEY,
    purpose    text        NOT NULL CHECK (purpose IN ('setup', 'invitation')),
    -- SHA-256 of the token.
    token_hash bytea       NOT NULL CHECK (octet_length(token_hash) = 32),
    staff_id   uuid        NOT NULL REFERENCES staff_users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    created_at timestamptz NOT NULL,
    CONSTRAINT one_time_tokens_token_hash_key UNIQUE (token_hash)
);

CREATE INDEX one_time_tokens_staff_id ON one_time_tokens (staff_id);
