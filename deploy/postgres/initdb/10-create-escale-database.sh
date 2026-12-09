#!/bin/sh
# Runs once, when the PostgreSQL container starts on an empty data directory.
# It creates the role Escale connects with, without superuser rights (least
# privilege), and its database. The superuser also creates the pgvector
# extension there, since it is not a trusted extension.
#
# The image's entrypoint sources this file instead of running it when the
# executable bit is lost (Git on Windows), so it changes no shell option.

: "${ESCALE_DB_PASSWORD:?ESCALE_DB_PASSWORD must be set to create the escale role}"

psql --set=ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'EOSQL'
\getenv escale_password ESCALE_DB_PASSWORD
CREATE ROLE escale LOGIN PASSWORD :'escale_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE escale OWNER escale;
\connect escale
CREATE EXTENSION IF NOT EXISTS vector;
EOSQL
