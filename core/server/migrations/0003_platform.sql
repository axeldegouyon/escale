CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  run_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL,
  dedupe_key text,
  locked_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX jobs_due ON jobs (run_at) WHERE status = 'queued';
CREATE INDEX jobs_locked ON jobs (locked_until) WHERE status = 'running';
CREATE INDEX jobs_finished ON jobs (updated_at) WHERE status IN ('done', 'failed');
CREATE UNIQUE INDEX jobs_dedupe_key ON jobs (dedupe_key) WHERE status = 'queued';

CREATE TABLE audit_log (
  id uuid PRIMARY KEY,
  actor_kind text NOT NULL CHECK (actor_kind IN
    ('visitor', 'customer', 'staff', 'api_key', 'agent', 'system')),
  actor_id uuid,
  run_id uuid,
  actor_label text,
  action text NOT NULL,
  target_kind text,
  target_id uuid,
  changes jsonb,
  created_at timestamptz NOT NULL
);
CREATE INDEX audit_log_actor ON audit_log (actor_id, id DESC);
CREATE INDEX audit_log_action ON audit_log (action, id DESC);
CREATE INDEX audit_log_target ON audit_log (target_id, id DESC);

-- Append-only, also for the role that owns the table
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM CURRENT_USER;

CREATE TABLE report_counters (
  day date NOT NULL,
  metric text NOT NULL,
  dimension text NOT NULL,
  value bigint NOT NULL,
  PRIMARY KEY (day, metric, dimension)
);
