#!/bin/sh
# Creates the application role and gives it the database, without any superuser right.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_password="$ESCALE_DATABASE_PASSWORD" <<'SQL'
CREATE ROLE escale LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
SELECT format('ALTER DATABASE %I OWNER TO escale', current_database()) \gexec
ALTER SCHEMA public OWNER TO escale;
SQL
