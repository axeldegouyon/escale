CREATE TABLE agent_profiles (
  id uuid PRIMARY KEY,
  audience text NOT NULL UNIQUE CHECK (audience IN ('visitor', 'customer', 'admin')),
  published_version_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE agent_profile_versions (
  id uuid PRIMARY KEY,
  profile_id uuid NOT NULL REFERENCES agent_profiles ON DELETE RESTRICT,
  version integer NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  system_prompt text NOT NULL CHECK (length(system_prompt) <= 20000),
  model_task text NOT NULL DEFAULT 'agent' CHECK (model_task = 'agent'),
  max_steps integer NOT NULL DEFAULT 8 CHECK (max_steps BETWEEN 1 AND 30),
  max_tokens_per_turn integer NOT NULL DEFAULT 60000
    CHECK (max_tokens_per_turn BETWEEN 1000 AND 1000000),
  handover_rules jsonb NOT NULL DEFAULT '[]',
  autonomous_ticket_categories text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  published_at timestamptz,
  UNIQUE (profile_id, version),
  UNIQUE (id, profile_id)
);
CREATE INDEX agent_profile_versions_created_by ON agent_profile_versions (created_by);
ALTER TABLE agent_profiles ADD FOREIGN KEY (published_version_id, id)
  REFERENCES agent_profile_versions (id, profile_id) ON DELETE NO ACTION;
CREATE INDEX agent_profiles_published_version_id ON agent_profiles (published_version_id);

CREATE TABLE profile_tools (
  profile_version_id uuid NOT NULL REFERENCES agent_profile_versions ON DELETE CASCADE,
  tool_id uuid NOT NULL REFERENCES tools ON DELETE CASCADE,
  PRIMARY KEY (profile_version_id, tool_id)
);
CREATE INDEX profile_tools_tool_id ON profile_tools (tool_id);

CREATE TABLE profile_collections (
  profile_version_id uuid NOT NULL REFERENCES agent_profile_versions ON DELETE CASCADE,
  collection_id uuid NOT NULL REFERENCES knowledge_collections ON DELETE CASCADE,
  PRIMARY KEY (profile_version_id, collection_id)
);
CREATE INDEX profile_collections_collection_id ON profile_collections (collection_id);

CREATE TABLE procedures (
  id uuid PRIMARY KEY,
  profile_version_id uuid NOT NULL REFERENCES agent_profile_versions ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  trigger text NOT NULL CHECK (length(trigger) BETWEEN 1 AND 1000),
  steps jsonb NOT NULL,
  rules jsonb NOT NULL DEFAULT '[]',
  position integer NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL,
  UNIQUE (profile_version_id, name)
);

CREATE TABLE topics (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 100),
  description text CHECK (length(description) <= 500),
  status text NOT NULL CHECK (status IN ('suggested', 'active', 'merged', 'dropped')),
  merged_into_id uuid REFERENCES topics ON DELETE SET NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX topics_merged_into_id ON topics (merged_into_id);

CREATE TABLE simulation_cases (
  id uuid PRIMARY KEY,
  audience text NOT NULL CHECK (audience IN ('visitor', 'customer', 'admin')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  transcript jsonb,
  persona jsonb,
  customer jsonb,
  recorded_results jsonb NOT NULL DEFAULT '{}',
  expectations jsonb NOT NULL,
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (num_nonnulls(transcript, persona) = 1)
);
CREATE INDEX simulation_cases_created_by ON simulation_cases (created_by);

CREATE TABLE simulation_results (
  id uuid PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES simulation_cases ON DELETE CASCADE,
  profile_version_id uuid NOT NULL REFERENCES agent_profile_versions ON DELETE CASCADE,
  passed boolean NOT NULL,
  trace jsonb NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX simulation_results_case_id ON simulation_results (case_id);
CREATE INDEX simulation_results_profile_version_id ON simulation_results (profile_version_id);
