#!/usr/bin/env bash
# Restores an encrypted backup into an EMPTY database. It never overwrites a database that holds tables.
#
#   scripts/ops/restore.sh BACKUP_FILE TARGET_DATABASE_URL
#
#   BACKUP_PASSPHRASE     the passphrase the backup was made with                           required
#   DATABASE_APP_ROLE     if set, the restricted application login is granted its privileges afterwards
#
# Connect as the role that should own the restored tables (the owner login). To replace production: restore
# into a new database, verify it (npm run db:verify), then point the application at it. See
# docs/operations/backup-restore.md.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
file="${1:?usage: restore.sh BACKUP_FILE TARGET_DATABASE_URL}"
target="${2:?usage: restore.sh BACKUP_FILE TARGET_DATABASE_URL}"
: "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE}"

tables="$(psql "$target" -X -q -t -A -v ON_ERROR_STOP=1 -c "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema IN ('public', 'pgboss', 'drizzle')")"
if [[ "$tables" != "0" ]]; then
  echo "[restore] refusing: the target database already has $tables tables. Restore into a new, empty database." >&2
  exit 1
fi

umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# Decrypt fully first: the file's authentication tag is checked before anything is loaded.
node "$here/crypt.mjs" decrypt "$file" > "$work/db.dump"
pg_restore --list "$work/db.dump" > /dev/null
# Tables and data load before indexes, constraints and triggers are created (pg_dump's post-data section),
# so the ledger's insert-only triggers do not block the restore. --exit-on-error stops at the first problem.
pg_restore --no-owner --no-privileges --exit-on-error --dbname="$target" "$work/db.dump"
echo "[restore] restored $(basename "$file")"

if [[ -n "${DATABASE_APP_ROLE:-}" ]]; then
  MIGRATION_DATABASE_URL="$target" node "$here/../../dist/scripts/migrate.mjs"
  echo "[restore] privileges granted to $DATABASE_APP_ROLE"
fi
