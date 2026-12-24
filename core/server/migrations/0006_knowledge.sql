CREATE TABLE knowledge_collections (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 100),
  description text CHECK (length(description) <= 1000),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE TABLE knowledge_documents (
  id uuid PRIMARY KEY,
  collection_id uuid NOT NULL REFERENCES knowledge_collections ON DELETE CASCADE,
  external_ref text CHECK (length(external_ref) <= 200),
  language language_code NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  body_markdown text NOT NULL CHECK (length(body_markdown) <= 200000),
  source_url text CHECK (length(source_url) <= 1000),
  status text NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
  tags text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES staff_users ON DELETE SET NULL,
  updated_by uuid REFERENCES staff_users ON DELETE SET NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  -- One reference of the host has one document per language
  UNIQUE (external_ref, language)
);
CREATE INDEX knowledge_documents_collection_id ON knowledge_documents (collection_id);
CREATE INDEX knowledge_documents_created_by ON knowledge_documents (created_by);
CREATE INDEX knowledge_documents_updated_by ON knowledge_documents (updated_by);

CREATE TABLE knowledge_chunks (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES knowledge_documents ON DELETE CASCADE,
  position integer NOT NULL,
  heading text,
  content text NOT NULL,
  content_hash bytea NOT NULL,
  ts_config regconfig NOT NULL,
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector(ts_config, coalesce(heading, '')), 'A') || to_tsvector(ts_config, content)
  ) STORED,
  created_at timestamptz NOT NULL,
  UNIQUE (document_id, position)
);
CREATE INDEX knowledge_chunks_search ON knowledge_chunks USING gin (search);

CREATE TABLE embedding_indexes (
  id uuid PRIMARY KEY,
  provider_id uuid REFERENCES llm_providers ON DELETE SET NULL,
  model text NOT NULL,
  dimensions integer NOT NULL CHECK (dimensions BETWEEN 1 AND 16000),
  status text NOT NULL CHECK (status IN ('building', 'active', 'retired')),
  created_at timestamptz NOT NULL,
  activated_at timestamptz
);
CREATE INDEX embedding_indexes_provider_id ON embedding_indexes (provider_id);
CREATE UNIQUE INDEX embedding_indexes_active ON embedding_indexes (status) WHERE status = 'active';

CREATE TABLE chunk_embeddings (
  chunk_id uuid NOT NULL REFERENCES knowledge_chunks ON DELETE CASCADE,
  index_id uuid NOT NULL REFERENCES embedding_indexes ON DELETE CASCADE,
  embedding vector NOT NULL,
  PRIMARY KEY (chunk_id, index_id)
);
CREATE INDEX chunk_embeddings_index_id ON chunk_embeddings (index_id);

CREATE TABLE knowledge_gaps (
  id uuid PRIMARY KEY,
  language language_code NOT NULL,
  query text NOT NULL CHECK (length(query) <= 500),
  best_score real,
  index_id uuid REFERENCES embedding_indexes ON DELETE SET NULL,
  embedding vector,
  resolved_by_document_id uuid REFERENCES knowledge_documents ON DELETE SET NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX knowledge_gaps_index_id ON knowledge_gaps (index_id);
CREATE INDEX knowledge_gaps_resolved_by ON knowledge_gaps (resolved_by_document_id);
