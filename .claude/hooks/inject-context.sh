#!/usr/bin/env bash
# UserPromptSubmit: puts the two facts that are most often wrong into every prompt.
#   1. git branch + how many files are uncommitted
#   2. which migrations are NOT in the live DB, from the last `npm run db:check` report
# Stays silent when there is nothing worth saying, so it does not tax every prompt.
# Contract: stdout is added to Claude's context. Any internal failure exits 0 with no output.
trap 'exit 0' ERR
. "$(dirname "$0")/lib.sh" || exit 0

lines=()

branch="$(git -C "$REPO" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
if [ -n "$branch" ]; then
  n="$(git -C "$REPO" status --porcelain 2>/dev/null | wc -l)"
  if (( n > 0 )); then lines+=("git: branch $branch, $n uncommitted file(s)"); else lines+=("git: branch $branch, clean"); fi
fi

summary="$(db_state_summary)"
if [ -z "$summary" ]; then
  lines+=("No DB schema report yet. Run 'cd server && npm run db:check' before trusting any claim about what is in the live database.")
else
  age="${summary%% *}"
  missing="${summary#* }"
  [ "$missing" = "$summary" ] && missing=""
  [ -n "$missing" ] && lines+=("DB DRIFT: migration(s) ${missing//,/, } are NOT in the live database. Do not assume a feature works end to end until they are run in the Supabase SQL editor.")
  (( age >= 7 )) && lines+=("DB schema report is $age days old (run: cd server && npm run db:check).")
fi

if (( ${#lines[@]} > 0 )); then
  echo "<project-state>"
  printf '%s\n' "${lines[@]}"
  echo "</project-state>"
fi
exit 0
