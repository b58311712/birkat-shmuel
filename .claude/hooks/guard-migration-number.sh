#!/usr/bin/env bash
# PreToolUse (Write): guard for NEW files in supabase/migrations.
# The whole system is ordered by the numeric prefix, and a duplicate or skipped number
# silently changes the order in which the schema is rebuilt. Catch it at write time.
# Contract: exit 2 + stderr blocks the tool call. Any internal failure exits 0.
trap 'exit 0' ERR
. "$(dirname "$0")/lib.sh" || exit 0

path="$(json_get tool_input.file_path)" || exit 0
[ -n "$path" ] || exit 0
[[ "$path" =~ supabase[/\\]migrations[/\\].+\.sql$ ]] || exit 0

# Editing an existing migration is a different decision, handled by the migration skill.
[ -e "$path" ] && exit 0

dir="$(dirname "$path")"
name="$(basename "$path")"

if [[ ! "$name" =~ ^([0-9]{14})_[a-z0-9_]+\.sql$ ]]; then
  {
    echo "BLOCKED: migration filename does not follow the convention."
    echo "  got:      $name"
    echo "  expected: 00000000000064_short_snake_case_name.sql"
    echo "  (14 digits, underscore, lowercase ascii name, .sql)"
  } >&2
  exit 2
fi
num=$((10#${BASH_REMATCH[1]}))

max=0
for f in "$dir"/*.sql; do
  [ -e "$f" ] || continue
  b="$(basename "$f")"
  if [[ "$b" =~ ^([0-9]{14})_ ]]; then
    n=$((10#${BASH_REMATCH[1]}))
    (( n > max )) && max=$n
  fi
done
expected=$((max + 1))

if (( num != expected )); then
  {
    echo "BLOCKED: migration number is out of sequence."
    echo "  highest existing: $max"
    echo "  you wrote:        $num"
    printf '  expected:         %d  (filename prefix %014d)\n' "$expected" "$expected"
    echo "If you deliberately need a different number, say so to the user first."
  } >&2
  exit 2
fi
exit 0
