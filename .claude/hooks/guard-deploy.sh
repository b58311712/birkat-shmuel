#!/usr/bin/env bash
# PreToolUse (Bash): guard for deploy/deploy.sh, the command that updates LIVE production.
# Production runs from this checkout on the VPS (Docker + nginx, see DEPLOY.md). `git push`
# only backs the code up to GitHub and deploys nothing, so the checks sit on the deploy:
#   1. LAST_UPDATED in client/src/lib/version.js must be today. It is shown in the admin
#      footer, and a stale value misleads the user in production.
#   2. A deploy needs a deliberate, current decision from the user.
# Contract: exit 2 + stderr blocks the tool call. Any internal failure exits 0.
trap 'exit 0' ERR
. "$(dirname "$0")/lib.sh" || exit 0

cmd="$(json_get tool_input.command)" || exit 0
[ -n "$cmd" ] || exit 0

# Match the script only where it is actually invoked: at the start of the command or right
# after a separator, so a grep or a commit message that merely mentions it does not fire.
printf '%s\n' "$cmd" | grep -qP '(^|[;&|(])\s*(sudo\s+)?((ba)?sh\s+)?(\S*/)?deploy/deploy\.sh\b' || exit 0

stamp="$(last_updated)"
[ -n "$stamp" ] || exit 0
[[ "$stamp" == "$TODAY"* ]] && exit 0

{
  echo "BLOCKED: LAST_UPDATED is stale, so this deploy would ship a wrong date to the live footer."
  echo "  client/src/lib/version.js currently says: $stamp"
  echo "  today is: $TODAY"
  echo "Set it to '$NOW' (or the real current time), commit, then deploy again."
  echo "Also confirm the user asked for this deploy in THIS session: deploy.sh updates live production."
} >&2
exit 2
