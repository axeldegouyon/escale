CREATE TABLE llm_providers (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('openai', 'anthropic')),
  base_url text NOT NULL CHECK (length(base_url) <= 500),
  api_style text CHECK (api_style IN ('responses', 'chat_completions')),
  api_key_encrypted bytea,
  dpa_url text CHECK (length(dpa_url) <= 500),
  capabilities jsonb,
  tested_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK ((kind = 'openai') = (api_style IS NOT NULL))
);

CREATE TABLE llm_task_models (
  task text PRIMARY KEY CHECK (task IN ('agent', 'guard', 'summary', 'embedding', 'simulation')),
  provider_id uuid NOT NULL REFERENCES llm_providers ON DELETE RESTRICT,
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
  -- Prices in micros per million tokens; without them the cost counts as zero
  input_price_micros bigint CHECK (input_price_micros >= 0),
  output_price_micros bigint CHECK (output_price_micros >= 0),
  fallback_provider_id uuid REFERENCES llm_providers ON DELETE RESTRICT,
  fallback_model text CHECK (length(fallback_model) BETWEEN 1 AND 200),
  fallback_input_price_micros bigint CHECK (fallback_input_price_micros >= 0),
  fallback_output_price_micros bigint CHECK (fallback_output_price_micros >= 0),
  updated_at timestamptz NOT NULL,
  CHECK ((fallback_provider_id IS NULL) = (fallback_model IS NULL))
);
CREATE INDEX llm_task_models_provider_id ON llm_task_models (provider_id);
CREATE INDEX llm_task_models_fallback_provider_id ON llm_task_models (fallback_provider_id);

CREATE TABLE llm_usage_daily (
  day date NOT NULL,
  task text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  principal_kind text NOT NULL,
  calls bigint NOT NULL DEFAULT 0,
  failed_calls bigint NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cost_micros bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (day, task, provider, model, principal_kind)
);
