-- pgvector stores the embeddings of the knowledge search (US-16).
-- It is not a trusted extension: only a superuser can create it, so it is
-- created once at install time (deploy/postgres/initdb does it for Docker
-- Compose) and Escale's own role stays without superuser rights. This
-- statement then does nothing; on a database where the extension is missing,
-- it stops the first start with a clear error.
CREATE EXTENSION IF NOT EXISTS vector;
