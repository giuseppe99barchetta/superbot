#!/usr/bin/env bash
# Tests prepare.sh (AC25.1-25.3) on throwaway git repos in a temp dir, with a stub cargo and a stub deploy.sh.
# Never touches the crontab or any real install. Run: deploy/update/test-prepare.sh
set -uo pipefail
HERE=$(dirname "$(realpath "$0")"); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fail=0; ok() { echo "  ok   $1"; }; bad() { echo "  FAIL $1"; fail=1; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
git() { command git -c user.name=t -c user.email=t@example.invalid "$@"; }
mkdir -p "$T/bin" "$T/tool"
cat > "$T/bin/cargo" <<'S'
#!/bin/sh
case "$1" in
  build) mkdir -p "$CARGO_TARGET_DIR/release"; echo "botd-$SUPERBOT_COMMIT" > "$CARGO_TARGET_DIR/release/botd"; echo ctl > "$CARGO_TARGET_DIR/release/botctl"; chmod +x "$CARGO_TARGET_DIR/release/"*;;
  test) [ -z "${FAKE_TEST_FAIL:-}" ];;
esac
S
chmod +x "$T/bin/cargo"
cp "$HERE/prepare.sh" "$T/tool/"
printf '#!/bin/sh\necho "$@" >> "%s/deploy-calls"\n' "$T" > "$T/tool/deploy.sh"; chmod +x "$T/tool/deploy.sh"
export PATH="$T/bin:$PATH"
CRON0=$(crontab -l 2>/dev/null | md5sum)

# case NAME: origin (bare) + SRC clone with installed = first commit, a new HOME with the conf.
mk() {
  H=$T/$1; mkdir -p "$H/.config/superbot" "$H/state"; export HOME=$H
  git init -q --bare "$H/origin.git"; git clone -q "$H/origin.git" "$H/src" 2>/dev/null
  (cd "$H/src" && git checkout -q -b main && echo a > f && git add f && git commit -qm one && git push -q origin main)
  printf 'SRC=$HOME/src\nSTATE=$HOME/state\nNEW_DIR=$HOME/state/new\n' > "$H/.config/superbot/update.conf"
  echo "{\"commit\": \"$(git -C "$H/src" rev-parse --short HEAD)\"}" > "$H/state/installed.json"
  rm -f "$T/deploy-calls"; ls "$H/state" > "$H/state.before"
}
push_new() { (cd "$H/src" && echo b >> f && git commit -qam two && git push -q origin main); }
run() { "$T/tool/prepare.sh" > "$H/out" 2>&1; echo $? > "$H/rc"; }
nothing_armed() { [ ! -e "$H/state/new" ] && [ ! -e "$T/deploy-calls" ] && [ "$(ls "$H/state")" = "$(cat "$H/state.before")" ]; }

echo "AC25.1 no new commits"
mk a; run
check "exit 0 and 'already up to date'" '[ "$(cat $H/rc)" = 0 ] && grep -q "already up to date" $H/out'
check "no folder or artifact created, deploy.sh not called" 'nothing_armed'

echo "AC25.2 new commits"
mk b; push_new; run
check "exit 0" '[ "$(cat $H/rc)" = 0 ]'
check "COMMIT = origin/main" '[ "$(cat $H/state/new/COMMIT)" = "$(git -C $H/src rev-parse origin/main)" ]'
check "SHA256SUMS verifies botd and botctl" '(cd $H/state/new && sha256sum -c --quiet SHA256SUMS && [ "$(wc -l < SHA256SUMS)" = 2 ])'
check "built with SUPERBOT_COMMIT = origin/main" 'grep -q "botd-$(git -C $H/src rev-parse origin/main)" $H/state/new/botd'
check "deploy.sh called once, with --dry-run only (never armed)" '[ "$(cat $T/deploy-calls)" = "--dry-run" ]'
check "build worktree removed" '[ -z "$(git -C $H/src worktree list | sed 1d)" ]'

echo "AC25.3 failures arm nothing"
mk c; push_new; FAKE_TEST_FAIL=1 run
check "failing tests: exit != 0, no artifacts, no deploy.sh" '[ "$(cat $H/rc)" != 0 ] && [ ! -e $H/state/new ] && [ ! -e $T/deploy-calls ]'
mk d; push_new; echo dirty >> "$H/src/f"; run
check "dirty checkout: exit != 0, nothing created" '[ "$(cat $H/rc)" != 0 ] && grep -q "not clean" $H/out && nothing_armed'
mk e; push_new; echo "{\"commit\": \"$(git -C "$H/src" rev-parse --short HEAD)\"}" > "$H/state/installed.json"; (cd "$H/src" && git reset -q --hard HEAD~1 && echo z > g && git add g && git commit -qm other && git push -qf origin main); run
check "origin/main not descending from installed: exit != 0, nothing created" '[ "$(cat $H/rc)" != 0 ] && grep -q "does not descend" $H/out && nothing_armed'
check "crontab identical after all cases" '[ "$(crontab -l 2>/dev/null | md5sum)" = "$CRON0" ]'
[ $fail = 0 ] && echo "ALL OK" || { echo "FAILED"; exit 1; }
