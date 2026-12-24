CREATE EXTENSION IF NOT EXISTS vector;

CREATE DOMAIN language_code AS text CHECK (VALUE ~ '^[a-z]{2}(-[A-Z]{2})?$');
CREATE DOMAIN email_address AS text
  CHECK (length(VALUE) <= 254 AND VALUE = lower(VALUE) AND VALUE ~ '^[^@\s<>"]+@[^@\s<>"]+$');

CREATE TABLE staff_users (
  id uuid PRIMARY KEY,
  email email_address NOT NULL UNIQUE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  role text NOT NULL CHECK (role IN ('admin', 'support')),
  language language_code NOT NULL,
  password_hash text,
  active boolean NOT NULL DEFAULT true,
  failed_logins integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  totp_secret_encrypted bytea,
  totp_enabled_at timestamptz,
  password_changed_at timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE staff_recovery_codes (
  id uuid PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES staff_users ON DELETE CASCADE,
  code_hash bytea NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX staff_recovery_codes_staff_id ON staff_recovery_codes (staff_id);

CREATE TABLE customers (
  id uuid PRIMARY KEY,
  external_id text NOT NULL UNIQUE CHECK (length(external_id) BETWEEN 1 AND 200),
  email email_address,
  name text CHECK (length(name) <= 200),
  language language_code NOT NULL,
  attributes jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  staff_id uuid REFERENCES staff_users ON DELETE CASCADE,
  customer_id uuid REFERENCES customers ON DELETE CASCADE,
  refresh_token_hash bytea NOT NULL UNIQUE,
  family_id uuid NOT NULL,
  signed_in_at timestamptz NOT NULL,
  auth_time timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  replaced_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL,
  CHECK (num_nonnulls(staff_id, customer_id) = 1)
);
CREATE INDEX sessions_staff_id ON sessions (staff_id);
CREATE INDEX sessions_customer_id ON sessions (customer_id);
CREATE INDEX sessions_family_id ON sessions (family_id);
CREATE INDEX sessions_expires_at ON sessions (expires_at);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  prefix text NOT NULL UNIQUE,
  key_hash bytea NOT NULL UNIQUE,
  scopes text[] NOT NULL,
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX api_keys_created_by ON api_keys (created_by);

CREATE TABLE one_time_tokens (
  id uuid PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('setup', 'invitation')),
  token_hash bytea NOT NULL UNIQUE,
  staff_id uuid REFERENCES staff_users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX one_time_tokens_staff_id ON one_time_tokens (staff_id);
