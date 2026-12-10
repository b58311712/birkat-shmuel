# Shared helpers for the hooks in this folder. Sourced, not run.
# Contract of every hook here: any internal failure exits 0 (never blocks by accident).

REPO="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
TODAY="$(TZ=Asia/Jerusalem date +%d.%m.%Y)"
NOW="$(TZ=Asia/Jerusalem date '+%d.%m.%Y %H:%M')"

# json_get <dotted.path>: reads JSON from stdin, prints the value (empty if missing).
json_get() {
  node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        const v = process.argv[1].split(".").reduce((o, k) => (o == null ? o : o[k]), JSON.parse(s.replace(/^﻿/, "")));
        process.stdout.write(v == null ? "" : String(v));
      } catch {}
    });' "$1"
}

# last_updated: the LAST_UPDATED stamp from client/src/lib/version.js (empty if missing).
last_updated() {
  grep -oP "LAST_UPDATED\s*=\s*'\K[^']+" "$REPO/client/src/lib/version.js" 2>/dev/null | head -1
}

# db_state_summary: "<age-days> <missing numbers comma-separated>" from .claude/db-state.json,
# or nothing when the report does not exist.
db_state_summary() {
  local f="$REPO/.claude/db-state.json"
  [ -f "$f" ] || return 0
  node -e '
    try {
      const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const age = Math.floor((Date.now() - new Date(s.checkedAt)) / 864e5);
      const missing = ((s.summary && s.summary.missing) || []).map((m) => m.number).join(",");
      process.stdout.write(age + " " + missing);
    } catch {}' "$f"
}
