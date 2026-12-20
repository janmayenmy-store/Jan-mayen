-- Creates the restricted login the running ERP uses (DATABASE_URL). Run once per database by a database
-- administrator (a role with CREATEROLE), then run `npm run db:migrate` with DATABASE_APP_ROLE set so the
-- login receives its privileges. See docs/operations/database-roles.md.
--
--   psql "$ADMIN_DATABASE_URL" -v app_role=jm_app -v app_password='…' -v owner=janmayen \
--        -f scripts/db/create-app-role.sql
--
-- The owner role keeps ownership of every table: only it can run migrations, alter tables or disable
-- triggers. The application login can read and write business data, and can only insert into the
-- journal and audit tables.
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'app_role', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role') \gexec

SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'app_role', :'app_password') \gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_role') \gexec
SELECT format('REVOKE CREATE ON SCHEMA public FROM %I', :'app_role') \gexec

-- Tables and sequences the owner creates in later migrations are granted automatically; db:migrate then
-- re-applies the append-only restrictions on the journal and audit tables.
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'owner', :'app_role') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', :'owner', :'app_role') \gexec
