#!/usr/bin/env bash
# Encrypted logical backup of the ERP database (audit finding C4).
#
#   BACKUP_DATABASE_URL   owner login (reads every schema, including the job queue)       required
#   BACKUP_PASSPHRASE     encrypts the dump (AES-256-GCM); keep a copy off the server       required
#   BACKUP_DIR            where backups are written                                         default /backups
#   BACKUP_RETENTION_DAYS delete backups older than this (the newest is always kept)        default 35
#   BACKUP_OFFSITE_DIR    optional second directory (a mounted off-site/cloud drive) that receives a copy
#
# Writes janmayen-<UTC time>.dump.enc and a .manifest.json with row counts taken just before the dump.
# Exits non-zero, and leaves no partial file, if anything fails.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${BACKUP_DATABASE_URL:?Set BACKUP_DATABASE_URL}"
: "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE}"
dir="${BACKUP_DIR:-/backups}"
keep_days="${BACKUP_RETENTION_DAYS:-35}"
mkdir -p "$dir"
umask 077

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
base="$dir/janmayen-$stamp"
partial="$base.dump.enc.partial"
trap 'rm -f "$partial" "$base.manifest.json.partial"' EXIT

# Row counts first: tables only grow during the dump, so a restore must hold at least these.
psql "$BACKUP_DATABASE_URL" -X -q -t -A -v ON_ERROR_STOP=1 <<'SQL' > "$base.manifest.json.partial"
SELECT json_build_object(
  'created_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'database', current_database(),
  'server_version', current_setting('server_version'),
  'tables', (SELECT json_object_agg(t.table_name, (xpath('/row/n/text()', query_to_xml(format('SELECT COUNT(*) AS n FROM public.%I', t.table_name), false, true, '')))[1]::text::bigint)
             FROM information_schema.tables t WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE')
);
SQL

# Custom format: compressed, and pg_restore can list or restore it selectively.
pg_dump --format=custom --compress=6 --no-owner --no-privileges --dbname="$BACKUP_DATABASE_URL" \
  | node "$here/crypt.mjs" encrypt > "$partial"
node "$here/crypt.mjs" check "$partial"
mv "$partial" "$base.dump.enc"
mv "$base.manifest.json.partial" "$base.manifest.json"
size="$(du -h "$base.dump.enc" | cut -f1)"
echo "[backup] wrote $base.dump.enc ($size)"

if [[ -n "${BACKUP_OFFSITE_DIR:-}" ]]; then
  mkdir -p "$BACKUP_OFFSITE_DIR"
  cp "$base.dump.enc" "$base.manifest.json" "$BACKUP_OFFSITE_DIR/"
  echo "[backup] copied to $BACKUP_OFFSITE_DIR"
fi

# Retention: remove old backups, but never the newest one.
newest="$(ls -1t "$dir"/janmayen-*.dump.enc 2>/dev/null | head -n1)"
find "$dir" -maxdepth 1 -name 'janmayen-*.dump.enc' -mtime +"$keep_days" ! -path "$newest" -print0 | while IFS= read -r -d '' f; do
  rm -f "$f" "${f%.dump.enc}.manifest.json"
  echo "[backup] removed $(basename "$f") (older than $keep_days days)"
done
