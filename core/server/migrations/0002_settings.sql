CREATE TABLE settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  instance_name text NOT NULL DEFAULT 'Escale' CHECK (length(instance_name) BETWEEN 1 AND 100),
  public_base_url text CHECK (length(public_base_url) <= 500),
  default_language language_code NOT NULL DEFAULT 'en',
  languages text[] NOT NULL DEFAULT '{en,fr}' CHECK (cardinality(languages) > 0),
  cors_allowed_origins text[] NOT NULL DEFAULT '{}',
  ticket_number_prefix text NOT NULL DEFAULT 'ESC' CHECK (ticket_number_prefix ~ '^[A-Z]{2,6}$'),
  attachments_to_ai boolean NOT NULL DEFAULT false,
  attachment_max_bytes bigint NOT NULL DEFAULT 10485760
    CHECK (attachment_max_bytes BETWEEN 1024 AND 52428800),
  ticket_retention_months integer NOT NULL DEFAULT 24
    CHECK (ticket_retention_months BETWEEN 1 AND 120),
  conversation_autoclose_hours integer NOT NULL DEFAULT 24
    CHECK (conversation_autoclose_hours BETWEEN 1 AND 24),
  ticket_waiting_autosolve_days integer NOT NULL DEFAULT 7
    CHECK (ticket_waiting_autosolve_days BETWEEN 1 AND 90),
  ticket_reopen_days integer NOT NULL DEFAULT 7 CHECK (ticket_reopen_days BETWEEN 1 AND 90),
  action_ttl_minutes integer NOT NULL DEFAULT 15 CHECK (action_ttl_minutes BETWEEN 1 AND 1440),
  staff_totp_required boolean NOT NULL DEFAULT false,
  step_up_minutes integer NOT NULL DEFAULT 5 CHECK (step_up_minutes BETWEEN 1 AND 5),
  ticket_overdue_hours integer DEFAULT 4 CHECK (ticket_overdue_hours BETWEEN 1 AND 720),
  llm_monthly_budget_micros bigint CHECK (llm_monthly_budget_micros >= 0),
  captcha_provider text NOT NULL DEFAULT 'none'
    CHECK (captcha_provider IN ('none', 'turnstile', 'hcaptcha', 'recaptcha')),
  captcha_site_key text CHECK (length(captcha_site_key) <= 200),
  captcha_secret_encrypted bytea,
  updated_by uuid REFERENCES staff_users ON DELETE SET NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE email_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  from_address email_address,
  from_name text CHECK (length(from_name) <= 100),
  smtp_host text CHECK (length(smtp_host) <= 253),
  smtp_port integer CHECK (smtp_port BETWEEN 1 AND 65535),
  smtp_tls text NOT NULL DEFAULT 'starttls' CHECK (smtp_tls IN ('none', 'starttls', 'tls')),
  smtp_username text CHECK (length(smtp_username) <= 254),
  smtp_password_encrypted bytea,
  dns_check jsonb,
  dns_checked_at timestamptz,
  updated_by uuid REFERENCES staff_users ON DELETE SET NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE host_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  token_algorithm text NOT NULL DEFAULT 'HS256' CHECK (token_algorithm IN ('HS256', 'EdDSA')),
  token_secret_encrypted bytea,
  token_public_key text CHECK (length(token_public_key) <= 2000),
  token_issuer text CHECK (length(token_issuer) <= 200),
  token_audience text CHECK (length(token_audience) <= 200),
  customer_attribute_schema jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_array_length(customer_attribute_schema) <= 20),
  updated_by uuid REFERENCES staff_users ON DELETE SET NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE theme_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  logo_storage_key text,
  colors jsonb NOT NULL DEFAULT '{}',
  font text CHECK (length(font) <= 100),
  default_mode text NOT NULL DEFAULT 'system'
    CHECK (default_mode IN ('system', 'light', 'dark', 'high_contrast')),
  updated_by uuid REFERENCES staff_users ON DELETE SET NULL,
  updated_at timestamptz NOT NULL
);
