CREATE TABLE ticket_categories (
  id uuid PRIMARY KEY,
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  labels jsonb NOT NULL,
  sensitive boolean NOT NULL DEFAULT false,
  agent_hint text CHECK (length(agent_hint) <= 500),
  position integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL
);

CREATE SEQUENCE ticket_number START 1001;

CREATE TABLE tickets (
  id uuid PRIMARY KEY,
  number bigint NOT NULL UNIQUE DEFAULT nextval('ticket_number'),
  customer_id uuid REFERENCES customers ON DELETE SET NULL,
  category_id uuid NOT NULL REFERENCES ticket_categories ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('open', 'waiting_for_customer', 'solved', 'closed')),
  subject text CHECK (length(subject) <= 200),
  language language_code NOT NULL,
  channel text NOT NULL CHECK (channel IN ('chat', 'form', 'api')),
  assignee_id uuid REFERENCES staff_users ON DELETE SET NULL,
  topic_id uuid REFERENCES topics ON DELETE SET NULL,
  summary text CHECK (length(summary) <= 5000),
  handover_reason text CHECK (length(handover_reason) <= 500),
  previous_ticket_id uuid REFERENCES tickets ON DELETE SET NULL,
  merged_into_id uuid REFERENCES tickets ON DELETE SET NULL,
  last_reply_by text CHECK (last_reply_by IN ('customer', 'support', 'ai_agent')),
  waiting_since timestamptz,
  first_response_at timestamptz,
  overdue_alerted_at timestamptz,
  solved_at timestamptz,
  solved_by text CHECK (solved_by IN ('agent', 'staff', 'customer', 'system')),
  closed_at timestamptz,
  erased_at timestamptz,
  subject_search tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(subject, ''))) STORED,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX tickets_customer_id ON tickets (customer_id, id DESC);
CREATE INDEX tickets_category_id ON tickets (category_id);
CREATE INDEX tickets_assignee_id ON tickets (assignee_id);
CREATE INDEX tickets_topic_id ON tickets (topic_id);
CREATE INDEX tickets_previous_ticket_id ON tickets (previous_ticket_id);
CREATE INDEX tickets_merged_into_id ON tickets (merged_into_id);
CREATE INDEX tickets_waiting ON tickets (waiting_since) WHERE status = 'open';
CREATE INDEX tickets_solved_at ON tickets (solved_at);
CREATE INDEX tickets_subject_search ON tickets USING gin (subject_search);

CREATE TABLE agent_runs (
  id uuid PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES tickets ON DELETE CASCADE,
  profile_version_id uuid NOT NULL REFERENCES agent_profile_versions ON DELETE RESTRICT,
  model text,
  status text NOT NULL CHECK (status IN ('running', 'awaiting_confirmation', 'done', 'failed')),
  steps integer NOT NULL,
  tainted boolean NOT NULL,
  input_tokens bigint NOT NULL,
  output_tokens bigint NOT NULL,
  cost_micros bigint NOT NULL,
  error_code text,
  started_at timestamptz NOT NULL,
  finished_at timestamptz
);
CREATE INDEX agent_runs_ticket_id ON agent_runs (ticket_id);
CREATE INDEX agent_runs_profile_version_id ON agent_runs (profile_version_id);
CREATE INDEX agent_runs_finished_at ON agent_runs (finished_at);

CREATE TABLE ticket_messages (
  id uuid PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES tickets ON DELETE CASCADE,
  author_kind text NOT NULL CHECK (author_kind IN ('customer', 'support', 'ai_agent')),
  author_staff_id uuid REFERENCES staff_users ON DELETE SET NULL,
  visibility text NOT NULL CHECK (visibility IN ('public', 'internal')),
  origin text NOT NULL CHECK (origin IN ('chat', 'reply', 'note', 'draft', 'system')),
  body text NOT NULL CHECK (length(body) <= 20000),
  run_id uuid REFERENCES agent_runs ON DELETE SET NULL,
  ai_sources jsonb,
  body_search tsvector GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED,
  created_at timestamptz NOT NULL
);
CREATE INDEX ticket_messages_ticket_id ON ticket_messages (ticket_id, created_at);
CREATE INDEX ticket_messages_author_staff_id ON ticket_messages (author_staff_id);
CREATE INDEX ticket_messages_run_id ON ticket_messages (run_id);
CREATE INDEX ticket_messages_body_search ON ticket_messages USING gin (body_search);

CREATE TABLE ticket_events (
  id uuid PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES tickets ON DELETE CASCADE,
  kind text NOT NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN
    ('customer', 'staff', 'agent', 'system', 'api_key')),
  actor_staff_id uuid REFERENCES staff_users ON DELETE SET NULL,
  actor_api_key_id uuid REFERENCES api_keys ON DELETE SET NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL
);
CREATE INDEX ticket_events_ticket_id ON ticket_events (ticket_id, id);
CREATE INDEX ticket_events_actor_staff_id ON ticket_events (actor_staff_id);
CREATE INDEX ticket_events_actor_api_key_id ON ticket_events (actor_api_key_id);

CREATE TABLE attachments (
  id uuid PRIMARY KEY,
  ticket_id uuid REFERENCES tickets ON DELETE CASCADE,
  message_id uuid REFERENCES ticket_messages ON DELETE SET NULL,
  customer_id uuid REFERENCES customers ON DELETE SET NULL,
  staff_id uuid REFERENCES staff_users ON DELETE SET NULL,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  media_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 bytea NOT NULL,
  storage_key text NOT NULL UNIQUE,
  key_encrypted bytea NOT NULL,
  scan_status text NOT NULL CHECK (scan_status IN ('clean', 'not_scanned')),
  created_at timestamptz NOT NULL
);
CREATE INDEX attachments_ticket_id ON attachments (ticket_id);
CREATE INDEX attachments_message_id ON attachments (message_id);
CREATE INDEX attachments_customer_id ON attachments (customer_id);
CREATE INDEX attachments_staff_id ON attachments (staff_id);
CREATE INDEX attachments_orphans ON attachments (created_at) WHERE ticket_id IS NULL;

CREATE TABLE ratings (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers ON DELETE CASCADE,
  message_id uuid UNIQUE,
  ticket_id uuid UNIQUE REFERENCES tickets ON DELETE CASCADE,
  helpful boolean NOT NULL,
  comment text CHECK (length(comment) <= 1000),
  created_at timestamptz NOT NULL,
  CHECK (num_nonnulls(message_id, ticket_id) = 1)
);
CREATE INDEX ratings_customer_id ON ratings (customer_id);

CREATE TABLE saved_replies (
  id uuid PRIMARY KEY,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  language language_code NOT NULL,
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX saved_replies_created_by ON saved_replies (created_by);

CREATE TABLE knowledge_suggestions (
  id uuid PRIMARY KEY,
  source_ticket_id uuid REFERENCES tickets ON DELETE SET NULL,
  source_gap_id uuid REFERENCES knowledge_gaps ON DELETE SET NULL,
  collection_id uuid NOT NULL REFERENCES knowledge_collections ON DELETE CASCADE,
  language language_code NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  body_markdown text NOT NULL CHECK (length(body_markdown) <= 20000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dropped')),
  pii_flagged boolean NOT NULL DEFAULT false,
  reviewed_by uuid REFERENCES staff_users ON DELETE SET NULL,
  document_id uuid REFERENCES knowledge_documents ON DELETE SET NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX knowledge_suggestions_source_ticket_id ON knowledge_suggestions (source_ticket_id);
CREATE INDEX knowledge_suggestions_source_gap_id ON knowledge_suggestions (source_gap_id);
CREATE INDEX knowledge_suggestions_collection_id ON knowledge_suggestions (collection_id);
CREATE INDEX knowledge_suggestions_reviewed_by ON knowledge_suggestions (reviewed_by);
CREATE INDEX knowledge_suggestions_document_id ON knowledge_suggestions (document_id);
