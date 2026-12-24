#!/usr/bin/env bash
# Tests prepare.sh (AC25.1-25.3 and review 1) on throwaway git repos in a temp dir, with stub cargo, crontab and deploy.sh.
# Never touches the real crontab or any real install. Run: deploy/update/test-prepare.sh
set -uo pipefail
HERE=$(dirname "$(realpath "$0")"); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fail=0; ok() { echo "  ok   $1"; }; bad() { echo "  FAIL $1"; fail=1; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
git() { command git -c user.name=t -c user.email=t@example.invalid "$@"; }
mkdir -p "$T/bin" "$T/tool"
cat > "$T/bin/cargo" <<'S'
#!/bin/sh
echo "$1" >> "$HOME/cargo-calls"
case "$1" in
  build) [ -e "$HOME/ui-built" ] || { echo "web/dist missing" >&2; exit 1; }; mkdir -p "$CARGO_TARGET_DIR/release"; echo "botd-$SUPERBOT_COMMIT" > "$CARGO_TARGET_DIR/release/botd"; echo ctl > "$CARGO_TARGET_DIR/release/botctl"; chmod +x "$CARGO_TARGET_DIR/release/"*;;
  test) sleep 3 </dev/null >/dev/null 2>&1 &  # a child that outlives the tests, like real test daemons
        [ -z "${FAKE_TEST_FAIL:-}" ];;
esac
S
cat > "$T/bin/crontab" <<'S'
#!/bin/sh
[ "$1" = -l ] || { [ -z "${FAKE_CRON_FAIL:-}" ] && exec cp "$1" "$HOME/cron"; exit 1; }
[ -e "$HOME/cron" ] && cat "$HOME/cron" || { echo "no crontab for t" >&2; exit 1; }
S
# Stub npm: records the calls, "run build" fails with FAKE_UI_FAIL; cargo build refuses to run before the UI is built, like include_bytes! would.
cat > "$T/bin/npm" <<'S'
#!/bin/sh
echo "$*" >> "$HOME/npm-calls"
case "$*" in *"run build"*) [ -z "${FAKE_UI_FAIL:-}" ] || exit 1; touch "$HOME/ui-built";; esac
S
chmod +x "$T/bin/cargo" "$T/bin/crontab" "$T/bin/npm"
cp "$HERE/prepare.sh" "$HERE/deploy.py" "$T/tool/"
sed -i "s|/tmp/superbot-cargo.lock|$T/cargo.lock|" "$T/tool/prepare.sh"  # stub builds: do not wait for a real one
printf '#!/bin/sh\necho "$@" >> "%s/deploy-calls"\n' "$T" > "$T/tool/deploy.sh"; chmod +x "$T/tool/deploy.sh"
export PATH="$T/bin:$PATH"
CRON0=$(command crontab -l 2>/dev/null | md5sum)

# conf VALUE_FOR_NEW_DIR: full conf as deploy.py wants it (prepare.sh uses its parser).
conf() { cat > "$H/.config/superbot/update.conf" <<C
SERVICE=superbot.service
SYSTEMCTL=/bin/false
CRONTAB=$T/bin/crontab
BIN_DIR=\$HOME/app/bin
ENV_FILE=\$HOME/app/.env
DB=\$HOME/data/app.sqlite
URL=http://127.0.0.1:3000
SRC=\$HOME/src
STATE=\$HOME/state
NEW_DIR=$1
NOTIFY=/bin/true
BRIDGE=\$HOME/b
BRIDGE_LOCK=\$HOME/b.lock
BRIDGE_STATE=\$HOME/b.json
WAIT_MAX_MIN=1
VERIFY_SEC=1
TAG=superbot-update-test
C
}
# case NAME: origin (bare) + SRC clone with installed = first commit, a new HOME with the conf.
mk() {
  H=$T/$1; mkdir -p "$H/.config/superbot" "$H/state" "$H/data"; export HOME=$H
  git init -q --bare "$H/origin.git"; git clone -q "$H/origin.git" "$H/src" 2>/dev/null
  (cd "$H/src" && git checkout -q -b main && echo a > f && git add f && git commit -qm one && git push -q origin main)
  conf '$HOME/state/new'
  echo "{\"commit\": \"$(git -C "$H/src" rev-parse --short HEAD)\"}" > "$H/state/installed.json"
  echo sentinel > "$H/data/app.sqlite"
  rm -f "$T/deploy-calls"; ls "$H/state" > "$H/state.before"
}
push_new() { (cd "$H/src" && echo b >> f && git commit -qam "two$RANDOM" && git push -q origin main); }
tip() { git -C "$H/origin.git" rev-parse main; }
run() { "$T/tool/prepare.sh" "$@" > "$H/out" 2>&1; echo $? > "$H/rc"; }
rc() { cat "$H/rc"; }
nothing_armed() { [ ! -e "$H/state/new" ] && [ ! -e "$T/deploy-calls" ] && [ "$(ls "$H/state" | grep -v '^deploy.lock$')" = "$(cat "$H/state.before")" ]; }
no_build() { [ ! -e "$H/cargo-calls" ]; }
sentinel() { [ "$(cat "$H/data/app.sqlite")" = sentinel ]; }

echo "AC25.1 no new commits"
mk a; run --expect "$(tip)"
check "exit 0 and 'already up to date'" '[ "$(rc)" = 0 ] && grep -q "already up to date" $H/out'
check "no folder or artifact created, deploy.sh not called" 'nothing_armed && no_build'

echo "AC25.2 new commits"
mk b; push_new; run --expect "$(tip)"
check "exit 0" '[ "$(rc)" = 0 ]'
check "COMMIT = origin/main" '[ "$(cat $H/state/new/COMMIT)" = "$(tip)" ]'
check "SHA256SUMS verifies botd and botctl" '(cd $H/state/new && sha256sum -c --quiet SHA256SUMS && [ "$(wc -l < SHA256SUMS)" = 2 ])'
check "built with SUPERBOT_COMMIT = origin/main" 'grep -q "botd-$(tip)" $H/state/new/botd'
check "deploy.sh called once, with --dry-run only (never armed)" '[ "$(cat $T/deploy-calls)" = "--dry-run" ]'
check "lock free as soon as prepare.sh exits (children do not inherit it)" 'flock -n $H/state/deploy.lock true'
check "build worktree and staging removed" '[ -z "$(git -C $H/src worktree list | sed 1d)" ] && [ -z "$(ls -d $H/state/new.* 2>/dev/null)" ]'
push_new; echo "{\"commit\": \"$(git -C "$H/src" rev-parse --short HEAD~1)\"}" > "$H/state/installed.json"; rm -f "$T/deploy-calls"; run --expect "$(tip)"
check "second run replaces the previous artifacts" '[ "$(rc)" = 0 ] && [ "$(cat $H/state/new/COMMIT)" = "$(tip)" ] && grep -q "botd-$(tip)" $H/state/new/botd'

echo "AC4 UI build"
mk u1; push_new; run --expect "$(tip)"
check "npm ci --ignore-scripts then run build, both before cargo" '[ "$(rc)" = 0 ] && sed -n 1p $H/npm-calls | grep -q "^--prefix web ci --ignore-scripts" && sed -n 2p $H/npm-calls | grep -q "^--prefix web run build"'
mk u2; push_new; FAKE_UI_FAIL=1 run --expect "$(tip)"
check "UI build fails: exit != 0, no cargo, no artifacts, no deploy.sh" '[ "$(rc)" != 0 ] && no_build && [ ! -e $H/state/new ] && [ ! -e $T/deploy-calls ] && [ -z "$(ls -d $H/state/new.* 2>/dev/null)" ]'

echo "AC25.3 failures arm nothing"
mk c; push_new; FAKE_TEST_FAIL=1 run --expect "$(tip)"
check "failing tests: exit != 0, no artifacts, no deploy.sh" '[ "$(rc)" != 0 ] && [ ! -e $H/state/new ] && [ ! -e $T/deploy-calls ]'
mk d; push_new; echo dirty >> "$H/src/f"; run --expect "$(tip)"
check "dirty checkout: exit != 0, nothing created" '[ "$(rc)" != 0 ] && grep -q "not clean" $H/out && nothing_armed'
mk e; push_new; echo "{\"commit\": \"$(git -C "$H/src" rev-parse --short HEAD)\"}" > "$H/state/installed.json"; (cd "$H/src" && git reset -q --hard HEAD~1 && echo z > g && git add g && git commit -qm other && git push -qf origin main); run --expect "$(tip)"
check "origin/main not descending from installed: exit != 0, nothing created" '[ "$(rc)" != 0 ] && grep -q "does not descend" $H/out && nothing_armed'

echo "Review 1, point 1: NEW_DIR never deletes foreign data"
mk f1; push_new; conf '$HOME/data'; run --expect "$(tip)"
check "NEW_DIR=\$HOME/data: exit != 0, sentinel kept, no build" '[ "$(rc)" != 0 ] && sentinel && no_build && [ ! -e $T/deploy-calls ]'
mk f2; push_new; ln -s "$H/data" "$H/state/new"; run --expect "$(tip)"
check "STATE/new is a symlink to data: exit != 0, sentinel kept" '[ "$(rc)" != 0 ] && sentinel && [ -L $H/state/new ] && no_build'
mk f3; push_new; conf '$HOME/state/x/../new'; run --expect "$(tip)"
check "NEW_DIR with ..: exit != 0" '[ "$(rc)" != 0 ] && no_build'
mk f4; push_new; mkdir "$H/state/new"; echo keep > "$H/state/new/mine"; run --expect "$(tip)"
check "STATE/new with a foreign file: exit != 0, file kept" '[ "$(rc)" != 0 ] && [ "$(cat $H/state/new/mine)" = keep ] && no_build'
mk f5; push_new; sed -i 's|^STATE=.*|STATE=$HOME|' "$H/.config/superbot/update.conf"; conf_new='$HOME/new'; sed -i "s|^NEW_DIR=.*|NEW_DIR=$conf_new|" "$H/.config/superbot/update.conf"; run --expect "$(tip)"
check "STATE=\$HOME (contains data and SRC): exit != 0" '[ "$(rc)" != 0 ] && sentinel && no_build'
mk f6; push_new; ln -s "$H/data" "$H/state/new.tmp"; run --expect "$(tip)"
check "old NEW_DIR.tmp symlink to data is not followed: sentinel kept" 'sentinel && [ -L $H/state/new.tmp ]'

echo "Review 1, point 2: only the expected commit is built"
mk g1; push_new; run
check "no --expect: exit != 0, no build" '[ "$(rc)" != 0 ] && no_build && nothing_armed'
mk g2; push_new; run --expect "$(git -C "$H/src" rev-parse HEAD~1)"
check "--expect != origin/main: exit != 0, no build, nothing created" '[ "$(rc)" != 0 ] && no_build && nothing_armed'
mk g3; push_new; run --expect "$(tip | cut -c1-7)"
check "short --expect refused" '[ "$(rc)" != 0 ] && no_build'
mk g4; git -C "$H/src" tag origin/main HEAD; push_new; run --expect "$(tip)"
check "a tag named origin/main does not hide the new commit" '[ "$(rc)" = 0 ] && [ "$(cat $H/state/new/COMMIT)" = "$(tip)" ]'

echo "Review 1, point 3: serialized, never over a pending deploy"
for ph in swapping signaled bridge finishing rb rb-signaled; do
  mk "h1$ph"; push_new; echo "{\"phase\": \"$ph\", \"commit\": \"0000000\"}" > "$H/state/run.json"; ls "$H/state" > "$H/state.before"; run --expect "$(tip)"
  check "pending deploy past the wait ($ph): exit != 0, no build, nothing created" '[ "$(rc)" != 0 ] && no_build && nothing_armed'
done
mk h2; push_new; echo "* * * * * x # superbot-update-test" > "$H/cron"; run --expect "$(tip)"
check "armed cron line with the TAG: exit != 0, no build" '[ "$(rc)" != 0 ] && no_build && nothing_armed'
mk h3; push_new; touch "$H/state/deploy.lock"; flock "$H/state/deploy.lock" sleep 5 & sleep 0.3; run --expect "$(tip)"; wait
check "deploy.lock held: exit != 0, no build" '[ "$(rc)" != 0 ] && no_build && nothing_armed'
mk h4; push_new; echo '{"phase": "done"}' > "$H/state/run.json"; run --expect "$(tip)"
check "finished deploy (done) does not block" '[ "$(rc)" = 0 ]'

echo "A deploy that waits can be replaced by a newer commit"
# pend PHASE COMMIT: as deploy.py arms it, with its artifacts and another cron line that is not ours.
pend() {
  echo "{\"kind\": \"deploy\", \"phase\": \"$1\", \"commit\": \"$2\"}" > "$H/state/run.json"
  mkdir "$H/state/new"; for f in botd botctl COMMIT SHA256SUMS; do echo old > "$H/state/new/$f"; done
  printf '%s\n' "0 4 * * * other" "* * * * * cd / && HOME=$H $T/tool/deploy.sh --cron >> $H/state/deploy.log 2>&1 # superbot-update-test" > "$H/cron"
  cp "$H/cron" "$H/cron.before"; cp "$H/state/run.json" "$H/run.before"
}
intact() { cmp -s "$H/cron" "$H/cron.before" && cmp -s "$H/state/run.json" "$H/run.before" && [ "$(cat "$H/state/new/botd")" = old ] && [ ! -e "$T/deploy-calls" ]; }
for ph in wait prepared; do
  mk "l$ph"; push_new; pend $ph 0000000; run --expect "$(tip)"
  check "$ph: replaced: new artifacts, old one withdrawn, only its cron line removed, not armed" '[ "$(rc)" = 0 ] && [ "$(cat $H/state/new/COMMIT)" = "$(tip)" ] && [ ! -e $H/state/run.json ] && [ "$(cat $H/cron)" = "0 4 * * * other" ] && [ "$(cat $T/deploy-calls)" = "--dry-run" ]'
done
ms() { stat -c %.3Y "$1" | tr -dc 0-9; }
mk l0; push_new; pend wait 0000000; run --expect "$(tip)"
check "done more than a second after the crontab was written: re-arming at once is seen by cron" '[ "$(rc)" = 0 ] && [ $(( $(ms $T/deploy-calls) - $(ms $H/cron) )) -gt 1000 ]'
mk l3; push_new; pend wait 0000000; FAKE_TEST_FAIL=1 run --expect "$(tip)"
check "new build fails: the old one stays armed with its artifacts" '[ "$(rc)" != 0 ] && [ -e $H/cargo-calls ] && intact'
mk l4; push_new; pend wait 0000000; run --expect "$(git -C "$H/src" rev-parse HEAD~1)"
check "not the approved commit: the old one stays armed" '[ "$(rc)" != 0 ] && no_build && intact'
mk l5; push_new; pend wait 0000000; FAKE_CRON_FAIL=1 run --expect "$(tip)"
check "crontab not writable: the old one stays armed with its artifacts" '[ "$(rc)" != 0 ] && [ -e $H/cargo-calls ] && intact'
mk l6; push_new; pend wait "$(tip | cut -c1-7)"; run --expect "$(tip)"
check "same commit already armed: exit != 0, not rebuilt" '[ "$(rc)" != 0 ] && grep -q "already armed" $H/out && no_build && intact'

echo "Review 2, point 1: STATE never inside SRC or another STATE"
botd_keep() { mkdir -p "$1"; echo keep > "$1/botd"; }
mk j1; push_new; sed -i 's|^STATE=.*|STATE=$HOME/src/state|; s|^NEW_DIR=.*|NEW_DIR=$HOME/src/state/new|' "$H/.config/superbot/update.conf"; echo "state/" >> "$H/src/.git/info/exclude"
mkdir -p "$H/src/state"; cp "$H/state/installed.json" "$H/src/state/"; botd_keep "$H/src/state/new"; run --expect "$(tip)"
check "STATE inside SRC (ignored by git): exit != 0, botd kept, no build" '[ "$(rc)" != 0 ] && [ "$(cat $H/src/state/new/botd)" = keep ] && no_build'
mk j2; push_new; ln -s "$H/src" "$H/srclink"; sed -i 's|^STATE=.*|STATE=$HOME/src/st|; s|^NEW_DIR=.*|NEW_DIR=$HOME/src/st/new|; s|^SRC=.*|SRC=$HOME/srclink|' "$H/.config/superbot/update.conf"; echo "st/" >> "$H/src/.git/info/exclude"
mkdir -p "$H/src/st"; cp "$H/state/installed.json" "$H/src/st/"; botd_keep "$H/src/st/new"; run --expect "$(tip)"
check "STATE inside the realpath of SRC: exit != 0, botd kept" '[ "$(rc)" != 0 ] && [ "$(cat $H/src/st/new/botd)" = keep ] && no_build'
mk j3; push_new; sed -i 's|^SRC=.*|SRC=$HOME/state/src|' "$H/.config/superbot/update.conf"; mv "$H/src" "$H/state/src"; ls "$H/state" > "$H/state.before"; run --expect "$(tip)"
check "SRC inside STATE: exit != 0, no build" '[ "$(rc)" != 0 ] && no_build && [ ! -e $H/state/new ]'
mk j4; push_new; sed -i 's|^STATE=.*|STATE=$HOME/state/inner|; s|^NEW_DIR=.*|NEW_DIR=$HOME/state/inner/new|' "$H/.config/superbot/update.conf"
mkdir -p "$H/state/inner"; cp "$H/state/installed.json" "$H/state/inner/"; botd_keep "$H/state/inner/new"; echo '{"phase": "wait"}' > "$H/state/run.json"; run --expect "$(tip)"
check "STATE inside another deploy STATE: exit != 0, botd kept" '[ "$(rc)" != 0 ] && [ "$(cat $H/state/inner/new/botd)" = keep ] && no_build'

echo "Review 2, point 2: no bytecode in git, prepare.sh from a clean checkout stays clean"
check "no generated files tracked in the repo" '[ -z "$(command git -C "$HERE" ls-files | grep -E "\.pyc$|__pycache__|\.log$|esiti")" ]'
mk k1; mkdir "$H/src/tool"; cp "$T/tool/prepare.sh" "$T/tool/deploy.py" "$T/tool/deploy.sh" "$H/src/tool/"; (cd "$H/src" && git add tool && git commit -qm tool && git push -q origin main)
echo "{\"commit\": \"$(git -C "$H/src" rev-parse --short HEAD)\"}" > "$H/state/installed.json"; push_new
"$H/src/tool/prepare.sh" --expect "$(tip)" > "$H/out" 2>&1; echo $? > "$H/rc"
check "prepare.sh run from inside SRC: exit 0, SRC still clean" '[ "$(rc)" = 0 ] && [ -z "$(git -C $H/src status --porcelain)" ]'
echo "Review 1, small: deploy.py refuses a folder that would break the cron line"
mk i1; mkdir -p "$T/a b"; cp "$HERE/deploy.py" "$HERE/deploy.sh" "$T/a b/"; "$T/a b/deploy.sh" --dry-run > "$H/out" 2>&1; echo $? > "$H/rc"
check "deploy.sh in a folder with a space: exit != 0 before any check" '[ "$(rc)" != 0 ] && grep -q "simple absolute path" $H/out'
check "real crontab identical after all cases" '[ "$(command crontab -l 2>/dev/null | md5sum)" = "$CRON0" ]'
[ $fail = 0 ] && echo "ALL OK" || { echo "FAILED"; exit 1; }
