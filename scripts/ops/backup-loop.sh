#!/usr/bin/env bash
# Scheduler for the ops container: runs backup.sh at each BACKUP_TIMES (local time, comma-separated HH:MM,
# default 02:30) and the restore drill after the first backup on DRILL_DAY_OF_MONTH (default 1; 0 = never).
# Uses TZ for local time (default Asia/Kuala_Lumpur). A failed run is logged and retried at the next slot.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export TZ="${TZ:-Asia/Kuala_Lumpur}"
times="${BACKUP_TIMES:-02:30}"
drill_day="${DRILL_DAY_OF_MONTH:-1}"
# Without timezone data, date(1) silently uses UTC and every backup would run 8 hours late.
if [[ ! -e "/usr/share/zoneinfo/$TZ" ]]; then
  echo "[ops] no timezone data for $TZ (install tzdata); refusing to schedule backups in the wrong time zone" >&2
  exit 1
fi

next_run() {
  local now best="" t cand
  now=$(date +%s)
  IFS=',' read -ra slots <<< "$times"
  for t in "${slots[@]}"; do
    cand=$(date -d "today ${t// /}" +%s)
    (( cand <= now )) && cand=$(date -d "tomorrow ${t// /}" +%s)
    [[ -z "$best" || $cand -lt $best ]] && best=$cand
  done
  echo "$best"
}

echo "[ops] backups at $times ($TZ); restore drill on day $drill_day of each month"
# A drill that passed this month (its report survives container restarts) is not repeated.
drilled_this_month() { grep -lqs "RESULT: PASS" "${BACKUP_DIR:-/backups}/drills/janmayen_drill_$(date -u +%Y%m)"*.txt 2>/dev/null; }
while true; do
  at=$(next_run)
  echo "[ops] next backup $(date -d "@$at" '+%Y-%m-%d %H:%M %Z')"
  sleep $(( at - $(date +%s) ))
  if "$here/backup.sh"; then
    if [[ "$drill_day" != "0" && "$(date +%-d)" -ge "$drill_day" ]] && ! drilled_this_month; then
      "$here/restore-drill.sh" || echo "[ops] RESTORE DRILL FAILED: see ${BACKUP_DIR:-/backups}/drills" >&2
    fi
  else
    echo "[ops] BACKUP FAILED" >&2
  fi
done
