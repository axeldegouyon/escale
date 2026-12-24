CREATE TABLE tool_connectors (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('http', 'database')),
  base_url text CHECK (length(base_url) <= 500),
  allowed_hosts text[] NOT NULL DEFAULT '{}',
  allow_private_network boolean NOT NULL DEFAULT false,
  credential_encrypted bytea,
  credential_header text CHECK (credential_header ~ '^[A-Za-z0-9-]{1,64}$'),
  read_database_url_encrypted bytea,
  write_database_url_encrypted bytea,
  published_policy_id uuid,
  assertion_key_encrypted bytea NOT NULL,
  timeout_ms integer NOT NULL DEFAULT 10000 CHECK (timeout_ms BETWEEN 100 AND 30000),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK ((kind = 'http') = (base_url IS NOT NULL)),
  CHECK (kind = 'database' OR read_database_url_encrypted IS NULL)
);
CREATE INDEX tool_connectors_created_by ON tool_connectors (created_by);

CREATE TABLE data_policies (
  id uuid PRIMARY KEY,
  connector_id uuid NOT NULL REFERENCES tool_connectors ON DELETE CASCADE,
  version integer NOT NULL,
  customer_table text NOT NULL,
  customer_key_column text NOT NULL,
  schema_snapshot jsonb NOT NULL,
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  published_at timestamptz,
  UNIQUE (connector_id, version),
  UNIQUE (id, connector_id)
);
CREATE INDEX data_policies_created_by ON data_policies (created_by);
ALTER TABLE tool_connectors ADD FOREIGN KEY (published_policy_id, id)
  REFERENCES data_policies (id, connector_id) ON DELETE NO ACTION;
CREATE INDEX tool_connectors_published_policy_id ON tool_connectors (published_policy_id);

CREATE TABLE data_resources (
  id uuid PRIMARY KEY,
  policy_id uuid NOT NULL REFERENCES data_policies ON DELETE CASCADE,
  table_name text NOT NULL,
  label text NOT NULL CHECK (label ~ '^[a-z][a-z0-9_]{1,40}$'),
  description text NOT NULL CHECK (length(description) <= 1000),
  scope text NOT NULL CHECK (scope IN ('owned', 'public', 'staff')),
  ownership_path jsonb,
  protected boolean NOT NULL,
  operations jsonb NOT NULL,
  columns jsonb NOT NULL,
  redacted_columns text[] NOT NULL DEFAULT '{}',
  UNIQUE (policy_id, label),
  CHECK (scope <> 'owned' OR ownership_path IS NOT NULL)
);

CREATE TABLE tools (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (name ~ '^[a-z][a-z0-9_]{2,63}$'),
  kind text NOT NULL CHECK (kind IN ('builtin', 'http', 'database', 'client')),
  connector_id uuid REFERENCES tool_connectors ON DELETE RESTRICT,
  published_version_id uuid,
  enabled boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK ((kind IN ('http', 'database')) = (connector_id IS NOT NULL))
);
CREATE INDEX tools_connector_id ON tools (connector_id);
CREATE INDEX tools_created_by ON tools (created_by);

CREATE TABLE tool_versions (
  id uuid PRIMARY KEY,
  tool_id uuid NOT NULL REFERENCES tools ON DELETE RESTRICT,
  version integer NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
  audiences text[] NOT NULL CHECK (audiences <@ ARRAY['visitor', 'customer', 'admin']),
  roles text[] NOT NULL CHECK (roles <@ ARRAY['admin', 'support']),
  risk text NOT NULL CHECK (risk IN ('read', 'write', 'destructive')),
  confirmation text NOT NULL CHECK (confirmation IN ('none', 'requester', 'approval')),
  confirmation_template jsonb,
  input_schema jsonb NOT NULL,
  output_schema jsonb,
  bindings jsonb NOT NULL DEFAULT '[]',
  ownership jsonb,
  output_fields text[] NOT NULL DEFAULT '{}',
  redacted_fields text[] NOT NULL DEFAULT '{}',
  data_resource_id uuid REFERENCES data_resources ON DELETE RESTRICT,
  request_mapping jsonb,
  database_operation jsonb,
  sql_text text CHECK (length(sql_text) <= 10000),
  rate_limit_per_minute integer NOT NULL DEFAULT 30
    CHECK (rate_limit_per_minute BETWEEN 1 AND 1000),
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  published_at timestamptz,
  UNIQUE (tool_id, version),
  UNIQUE (id, tool_id)
);
CREATE INDEX tool_versions_data_resource_id ON tool_versions (data_resource_id);
CREATE INDEX tool_versions_created_by ON tool_versions (created_by);
ALTER TABLE tools ADD FOREIGN KEY (published_version_id, id)
  REFERENCES tool_versions (id, tool_id) ON DELETE NO ACTION;
CREATE INDEX tools_published_version_id ON tools (published_version_id);

CREATE TABLE tool_calls (
  id uuid PRIMARY KEY,
  tool_version_id uuid NOT NULL REFERENCES tool_versions ON DELETE RESTRICT,
  run_id uuid,
  pending_action_id uuid,
  audience text NOT NULL,
  principal_kind text NOT NULL,
  principal_id uuid,
  arguments_redacted jsonb NOT NULL,
  arguments_hash bytea NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('succeeded', 'refused', 'pending', 'failed')),
  refused_by text,
  connector_status integer,
  duration_ms integer NOT NULL,
  test boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL
);
CREATE INDEX tool_calls_tool_version_id ON tool_calls (tool_version_id, id DESC);
CREATE INDEX tool_calls_principal_id ON tool_calls (principal_id, id DESC);
CREATE INDEX tool_calls_run_id ON tool_calls (run_id);

-- Append-only, also for the role that owns the table
REVOKE UPDATE, DELETE, TRUNCATE ON tool_calls FROM CURRENT_USER;
