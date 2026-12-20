#!/bin/bash
# First-start setup for the PostgreSQL container (mounted into /docker-entrypoint-initdb.d). Creates:
#   - the owner login, which owns the ERP database and every table, runs migrations and backups, and may
#     create scratch databases for restore drills (CREATEDB); it is not a superuser;
#   - the restricted application login the web app and worker use (see scripts/db/create-app-role.sql).
# Runs once, when the data volume is empty. Passwords come from the container's environment.
set -euo pipefail
: "${JM_DB_NAME:?}" "${JM_OWNER_ROLE:?}" "${JM_OWNER_PASSWORD:?}" "${JM_APP_ROLE:?}" "${JM_APP_PASSWORD:?}"
app_role_sql="${JM_APP_ROLE_SQL:-/jm/create-app-role.sql}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner="$JM_OWNER_ROLE" -v owner_password="$JM_OWNER_PASSWORD" -v db="$JM_DB_NAME" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER CREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'owner', :'owner_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'owner') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'owner')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'db') \gexec
SQL

# The public schema belongs to the owner, so only it can create tables there.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$JM_DB_NAME" -v owner="$JM_OWNER_ROLE" <<'SQL'
SELECT format('ALTER SCHEMA public OWNER TO %I', :'owner') \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$JM_DB_NAME" \
  -v app_role="$JM_APP_ROLE" -v app_password="$JM_APP_PASSWORD" -v owner="$JM_OWNER_ROLE" \
  -f "$app_role_sql"
echo "[init] created $JM_OWNER_ROLE (owner) and $JM_APP_ROLE (application) for $JM_DB_NAME"
