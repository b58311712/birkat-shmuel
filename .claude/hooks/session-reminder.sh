#!/usr/bin/env bash
# Stop hook: a short end-of-turn reminder about loose ends in this repo.
# Deliberately non-blocking (exit 0). A blocking Stop hook can trap the session in a
# loop, and none of these findings justify that.
# Contract: stdout is shown in the transcript. Any internal failure exits 0.
trap 'exit 0' ERR
. "$(dirname "$0")/lib.sh" || exit 0

notes=()

# A migration file that was written but never run is the single most common loose end
# in this project, so it is checked first.
mig="$(git -C "$REPO" status --porcelain 2>/dev/null | grep -c 'supabase/migrations/.*\.sql' || true)"
(( mig > 0 )) && notes+=("- $mig migration file(s) changed or added. Run them in the Supabase SQL editor, then: cd server && npm run db:check")

summary="$(db_state_summary)"
missing="${summary#* }"
[ "$missing" = "$summary" ] && missing=""
[ -n "$missing" ] && notes+=("- migration(s) ${missing//,/, } are still not in the live DB")

# A stale footer date is only worth mentioning when there is something to ship.
dirty="$(git -C "$REPO" status --porcelain 2>/dev/null | wc -l)"
if (( dirty > 0 )); then
  stamp="$(last_updated)"
  if [ -n "$stamp" ] && [[ "$stamp" != "$TODAY"* ]]; then
    notes+=("- LAST_UPDATED in client/src/lib/version.js still says $stamp; refresh it before the next deploy (deploy/deploy.sh)")
  fi
fi

if (( ${#notes[@]} > 0 )); then
  echo "open loose ends:"
  printf '%s\n' "${notes[@]}"
fi
exit 0
