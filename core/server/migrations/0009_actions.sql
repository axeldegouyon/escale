CREATE TABLE pending_actions (
  id uuid PRIMARY KEY,
  tool_version_id uuid NOT NULL REFERENCES tool_versions ON DELETE RESTRICT,
  customer_id uuid REFERENCES customers ON DELETE CASCADE,
  staff_id uuid REFERENCES staff_users ON DELETE CASCADE,
  api_key_id uuid REFERENCES api_keys ON DELETE CASCADE,
  run_id uuid,
  ticket_id uuid REFERENCES tickets ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('proposed', 'confirmed', 'awaiting_approval', 'approved',
    'executed', 'rejected', 'expired', 'failed')),
  arguments_encrypted bytea,
  arguments_hash bytea NOT NULL,
  row_hash bytea,
  needs_approval boolean NOT NULL,
  needs_step_up boolean NOT NULL,
  idempotency_key uuid NOT NULL UNIQUE,
  confirmed_at timestamptz,
  approved_by uuid REFERENCES staff_users ON DELETE SET NULL,
  approved_at timestamptz,
  rejected_reason text CHECK (length(rejected_reason) <= 500),
  executed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  -- Nobody approves their own request
  CHECK (approved_by IS NULL OR approved_by IS DISTINCT FROM staff_id),
  CHECK (num_nonnulls(customer_id, staff_id, api_key_id) <= 1),
  -- The exact arguments are gone once the action has reached its end
  CHECK (status NOT IN ('executed', 'rejected', 'expired', 'failed') OR arguments_encrypted IS NULL)
);
CREATE INDEX pending_actions_tool_version_id ON pending_actions (tool_version_id);
CREATE INDEX pending_actions_customer_id ON pending_actions (customer_id);
CREATE INDEX pending_actions_staff_id ON pending_actions (staff_id);
CREATE INDEX pending_actions_api_key_id ON pending_actions (api_key_id);
CREATE INDEX pending_actions_ticket_id ON pending_actions (ticket_id);
CREATE INDEX pending_actions_approved_by ON pending_actions (approved_by);
CREATE INDEX pending_actions_waiting ON pending_actions (created_at)
  WHERE status = 'awaiting_approval';
