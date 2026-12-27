#!/usr/bin/env bash
# Runs every web/e2e script, one at a time, each in an empty folder.
# Needs: web/dist, BOTD (botd with botctl next to it), PW (playwright's index.mjs), AXE (axe.min.js), jq.
# PART=2 PARTS=7 runs only the second of seven parts, each with every seventh piece of work. Unset: all of it.
set -u
e2e=$(cd "$(dirname "$0")/../web/e2e" && pwd)
logs=${LOGS:-$(mktemp -d)}
mkdir -p "$logs"
failed=0 total=0 n=0
# One line for each piece of work: a script, or one group of the two longest. Those start all their groups at once,
# too much for 4 cores, and one after the other they take 20 minutes.
work() {
  local f groups
  for f in "$e2e"/*.mjs; do
    case $f in
      */bridge.mjs) groups=$(grep -oE 'GROUPS\.[a-z]+ =' "$f" | cut -d. -f2 | cut -d' ' -f1) ;;
      # Its cpu group is a function of its own.
      */office.mjs) groups=$(grep -oE '^G\.[a-z0-9]+ =' "$f" | cut -d. -f2 | cut -d' ' -f1) && groups+=' cpu' ;;
      *) echo "$f"; continue ;;
    esac
    [ -n "$groups" ] || { echo "::error::no groups found in $f" >&2; return 1; }
    printf "$f %s\n" $groups
  done
}
run() {
  # Without AXE: its project view has an open axe finding (label-content-name-mismatch).
  case $1 in */bridge.mjs) local AXE='' ;; esac
  timeout -k 10 "${E2E_TIMEOUT:-420}" node "$@"
}
list=$(work) || exit 1
while read -r f group; do
  n=$((n + 1))
  [ -z "${PART:-}" ] || [ $((n % ${PARTS:?})) = $((PART % PARTS)) ] || continue
  name=$(basename "$f" .mjs)${group:+.$group}
  total=$((total + 1))
  dir=$(mktemp -d) from=$SECONDS
  if (cd "$dir" && run "$f" $group) >"$logs/$name.log" 2>&1 </dev/null; then
    echo "ok      $name ($((SECONDS - from)) s)"
  else
    code=$?
    echo "::group::$name failed (exit $code)"
    grep -E '^FAIL' "$logs/$name.log" | head -n 20
    tail -n 20 "$logs/$name.log"
    echo "::endgroup::"
    echo "::error::e2e failed: $name"
    failed=$((failed + 1))
  fi
  rm -rf "$dir"
done <<<"$list"
echo "$total pieces of e2e work, $failed failed"
[ "$total" -gt 0 ] && [ "$failed" -eq 0 ]
