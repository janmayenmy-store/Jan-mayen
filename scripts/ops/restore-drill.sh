#!/usr/bin/env bash
# Restore drill: proves the latest backup can be restored and holds complete, balanced books.
#
# Restores the newest backup into a scratch database, runs the verification (every entry balances, the trial
# balance balances, receivables/payables/inventory reconcile, row counts match the manifest), writes a report
# to $BACKUP_DIR/drills/ and drops the scratch database. Exits non-zero if any step or check fails.
#
#   DRILL_ADMIN_URL     a login allowed to create databases (the owner login, given CREATEDB)   required
#   BACKUP_PASSPHRASE, BACKUP_DIR as for backup.sh
#   BACKUP_FILE         optional: drill this file instead of the newest
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${DRILL_ADMIN_URL:?Set DRILL_ADMIN_URL}"
: "${BACKUP_PASSPHRASE:?Set BACKUP_PASSPHRASE}"
dir="${BACKUP_DIR:-/backups}"
file="${BACKUP_FILE:-$(ls -1t "$dir"/janmayen-*.dump.enc 2>/dev/null | head -n1)}"
[[ -n "$file" && -f "$file" ]] || { echo "[drill] no backup found in $dir" >&2; exit 1; }
manifest="${file%.dump.enc}.manifest.json"

scratch="janmayen_drill_$(date -u +%Y%m%d%H%M%S)"
# Same server and credentials, scratch database name.
scratch_url="$(node -e 'const u = new URL(process.argv[1]); u.pathname = "/" + process.argv[2]; console.log(u.toString())' "$DRILL_ADMIN_URL" "$scratch")"
mkdir -p "$dir/drills"
report="$dir/drills/$scratch.txt"

cleanup() { psql "$DRILL_ADMIN_URL" -X -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$scratch\"" >/dev/null 2>&1 || true; }
trap cleanup EXIT

set +e
{
  set -e
  echo "Restore drill $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "Backup: $(basename "$file")"
  start=$(date +%s)
  psql "$DRILL_ADMIN_URL" -X -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$scratch\""
  "$here/restore.sh" "$file" "$scratch_url"
  echo "Restore time: $(( $(date +%s) - start ))s"
  args=()
  [[ -f "$manifest" ]] && args=(--manifest "$manifest")
  DATABASE_URL="$scratch_url" node "$here/../../dist/scripts/verify.mjs" "${args[@]}"
} 2>&1 | tee "$report"
status=${PIPESTATUS[0]}
set -e
if [[ $status -eq 0 ]]; then echo "RESULT: PASS" | tee -a "$report"; else echo "RESULT: FAIL" | tee -a "$report"; fi
exit "$status"
