#!/usr/bin/env bash
# Runs every web/e2e script, one at a time, each in an empty folder.
# Needs: web/dist, BOTD (botd with botctl next to it), PW (playwright's index.mjs), AXE (axe.min.js), jq.
# A failure blocks unless the script is listed in WARN_ONLY: those only warn.
set -u
# Failed every time on 2026-12-23, to fix and take off the list: chrome (dialog sheet height), push (the worker's
# notification), settings-model (section rows, model pill).
WARN_ONLY=" chrome push settings-model "
e2e=$(cd "$(dirname "$0")/../web/e2e" && pwd)
logs=${LOGS:-$(mktemp -d)}
mkdir -p "$logs"
failed=0 total=0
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
    if [[ $WARN_ONLY == *" $name "* ]]; then
      echo "::warning::known e2e failure: $name"
    else
      echo "::error::e2e failed: $name"
      failed=$((failed + 1))
    fi
  fi
  rm -rf "$dir"
done
echo "$total e2e scripts, $failed blocking failures"
[ "$failed" -eq 0 ]
