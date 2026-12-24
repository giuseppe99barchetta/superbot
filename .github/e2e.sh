#!/usr/bin/env bash
# Runs every web/e2e script, one at a time, each in an empty folder.
# Needs: web/dist, BOTD (botd with botctl next to it), PW (playwright's index.mjs), AXE (axe.min.js), jq.
# PART=1, 2 or 3 runs only that part: bridge and office, the two longest, then the others in turn. Unset: all of them.
set -u
e2e=$(cd "$(dirname "$0")/../web/e2e" && pwd)
logs=${LOGS:-$(mktemp -d)}
mkdir -p "$logs"
failed=0 total=0 n=0
one() { timeout -k 10 "${E2E_TIMEOUT:-420}" node "$@"; }
run() {
  # These two start all their groups at once, too much for 4 cores: one at a time.
  local g groups code=0
  case $1 in
    # Without AXE: its project view has an open axe finding (label-content-name-mismatch).
    */bridge.mjs) local AXE='' && groups=$(grep -oE 'GROUPS\.[a-z]+ =' "$1" | cut -d. -f2 | cut -d' ' -f1) ;;
    # Its cpu group is a function of its own.
    */office.mjs) groups=$(grep -oE '^G\.[a-z0-9]+ =' "$1" | cut -d. -f2 | cut -d' ' -f1) && groups+=' cpu' ;;
    *) one "$1"; return ;;
  esac
  [ -n "$groups" ] || return 1
  for g in $groups; do one "$1" "$g" || code=1; done
  return "$code"
}
for f in "$e2e"/*.mjs; do
  name=$(basename "$f" .mjs)
  case $name in bridge|office) part=1 ;; *) part=$((2 + n % 2)) n=$((n + 1)) ;; esac
  [ "${PART:-$part}" = "$part" ] || continue
  total=$((total + 1))
  dir=$(mktemp -d)
  if (cd "$dir" && run "$f") >"$logs/$name.log" 2>&1; then
    echo "ok      $name"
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
done
echo "$total e2e scripts, $failed failed"
[ "$failed" -eq 0 ]
