CREATE TABLE contact_requests (
  id uuid PRIMARY KEY,
  email email_address NOT NULL,
  language language_code NOT NULL,
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL
);

CREATE TABLE email_messages (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
  recipient_customer_id uuid REFERENCES customers ON DELETE CASCADE,
  recipient_staff_id uuid REFERENCES staff_users ON DELETE CASCADE,
  recipient_address email_address,
  language language_code NOT NULL,
  ticket_id uuid REFERENCES tickets ON DELETE CASCADE,
  pending_action_id uuid REFERENCES pending_actions ON DELETE SET NULL,
  contact_request_id uuid REFERENCES contact_requests ON DELETE SET NULL,
  attempts integer NOT NULL DEFAULT 0,
  provider_message_id text,
  last_error text,
  created_at timestamptz NOT NULL,
  sent_at timestamptz,
  failed_at timestamptz
);
CREATE INDEX email_messages_customer ON email_messages (recipient_customer_id, created_at);
CREATE INDEX email_messages_staff ON email_messages (recipient_staff_id);
CREATE INDEX email_messages_ticket_id ON email_messages (ticket_id);
CREATE INDEX email_messages_pending_action_id ON email_messages (pending_action_id);
CREATE INDEX email_messages_contact_request_id ON email_messages (contact_request_id);

CREATE TABLE webhook_endpoints (
  id uuid PRIMARY KEY,
  url text NOT NULL CHECK (length(url) <= 500),
  secret_encrypted bytea NOT NULL,
  events text[] NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX webhook_endpoints_created_by ON webhook_endpoints (created_by);

CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY,
  endpoint_id uuid NOT NULL REFERENCES webhook_endpoints ON DELETE CASCADE,
  event text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_status_code integer,
  last_error text,
  created_at timestamptz NOT NULL,
  delivered_at timestamptz
);
CREATE INDEX webhook_deliveries_endpoint_id ON webhook_deliveries (endpoint_id, id DESC);

CREATE TABLE privacy_requests (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('export', 'erasure')),
  status text NOT NULL CHECK (status IN ('queued', 'done', 'failed')),
  customer_id uuid REFERENCES customers ON DELETE SET NULL,
  requested_by_api_key_id uuid REFERENCES api_keys ON DELETE SET NULL,
  archive_storage_key text,
  archive_key_encrypted bytea,
  archive_expires_at timestamptz,
  created_at timestamptz NOT NULL,
  completed_at timestamptz
);
CREATE INDEX privacy_requests_customer_id ON privacy_requests (customer_id);
CREATE INDEX privacy_requests_api_key_id ON privacy_requests (requested_by_api_key_id);
