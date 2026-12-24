#!/usr/bin/env bash
# Prepare an update: fetch, check origin/main is the approved commit, build, test, write artifacts for deploy.sh and
# check them with its dry run. Never arms.
#   prepare.sh --expect <full sha of origin/main, already reviewed>
# Config: $HOME/.config/superbot/update.conf (see update.conf.example), read with deploy.py's own parser.
set -euo pipefail
die() { echo "prepare.sh: $*" >&2; exit 1; }
[ $# = 2 ] && [ "$1" = --expect ] && [[ $2 =~ ^[0-9a-f]{40}$ ]] || die "usage: prepare.sh --expect <40-hex sha of origin/main>"
EXPECT=$2
DIR=$(dirname "$(realpath "$0")")
# One parser for both scripts; then NEW_DIR must be exactly STATE/new, STATE a dedicated canonical folder.
OUT=$(python3 -I -B - "$DIR" <<'P'
import os, sys
sys.path.insert(0, sys.argv[1])
from deploy import C, SAFE, die  # module level only reads and validates the conf
st, new, src = C["STATE"], C["NEW_DIR"], C.get("SRC", "")
if not SAFE.match(src):
    die("update.conf: SRC must be a simple absolute path")
if os.path.realpath(st) != st or new != st + "/new":
    die("update.conf: STATE must be a canonical path (no symlink, no ..) and NEW_DIR exactly STATE/new")
for p in (C["HOME"], src, C["BIN_DIR"], C["DB"], C["ENV_FILE"]):
    rp = os.path.realpath(p)
    if rp == st or rp.startswith(st + "/"):
        die(f"update.conf: STATE must be a dedicated folder, it contains {p}")
# Inside SRC, files ignored by git (or a checkout) could be overwritten; inside another STATE, its lock does not cover us.
rsrc = os.path.realpath(src)
if st.startswith(rsrc + "/"):
    die(f"update.conf: STATE must not be inside SRC ({rsrc})")
a = os.path.dirname(st)
while a != "/":
    if any(os.path.lexists(os.path.join(a, f)) for f in ("installed.json", "run.json", "deploy.lock")):
        die(f"update.conf: STATE must not be inside another deploy folder ({a})")
    a = os.path.dirname(a)
if os.path.islink(new) or (os.path.lexists(new) and not os.path.isdir(new)):
    die(f"{new} is a link or not a folder: not touching it")
if os.path.isdir(new) and set(os.listdir(new)) - {"botd", "botctl", "COMMIT", "SHA256SUMS"}:
    die(f"{new} has files prepare.sh did not write: not touching it")
print(src, st, new, C["TAG"], C["CRONTAB"], sep="\n")
P
) || { echo "$OUT" >&2; exit 1; }  # deploy.py's die() logs to stdout
mapfile -t V <<<"$OUT"
SRC=${V[0]} STATE=${V[1]} NEW=${V[2]} TAG=${V[3]} CRONTAB=${V[4]}
[ -f "$STATE/installed.json" ] || die "$STATE/installed.json missing: see README, 'First run'"
# Same lock as deploy.py: no arming and no cron step while preparing, and no second prepare.
exec 9>>"$STATE/deploy.lock"
flock -n 9 || die "another prepare or deploy step is running"
read -r PHASE PENDING < <(python3 -I -c 'import json,sys; r = json.load(open(sys.argv[1])); print(r["phase"], r.get("commit", "?"))' "$STATE/run.json" 2>/dev/null || echo none)
case $PHASE in
  none|done) PENDING= ;;
  wait|prepared) # armed, nothing touched yet: it stays armed until the new artifacts are ready (this lock pauses it)
    [ "$PENDING" != "${EXPECT:0:7}" ] || die "$PENDING is already armed: it installs as soon as no Bot is working" ;;
  *) die "a deploy is pending (phase $PHASE): finish it first" ;;
esac
CRON=$("$CRONTAB" -l 2>&1) || case $CRON in *"no crontab"*) CRON= ;; *) die "crontab not readable" ;; esac
[ -n "$PENDING" ] || ! grep -q "# $TAG\$" <<<"$CRON" || die "a deploy is armed (cron line # $TAG)"
# Children never get fd 9: a leftover process (a test daemon) would keep the lock and block deploy.sh.
g() { git -C "$SRC" "$@" 9>&-; }
[ -z "$(g status --porcelain)" ] || die "source checkout is not clean: $SRC"
g fetch origin +refs/heads/main:refs/remotes/origin/main
TIP=$(g rev-parse --verify "refs/remotes/origin/main^{commit}")
[ "$TIP" = "$EXPECT" ] || die "origin/main is $TIP, not the approved $EXPECT: nothing built"
INST=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["commit"])' "$STATE/installed.json")
[[ $INST =~ ^[0-9a-f]{7,40}$ ]] || die "installed.json: bad commit"
INST_FULL=$(g rev-parse --verify "$INST^{commit}") || die "installed commit $INST not in the checkout"
g merge-base --is-ancestor "$INST_FULL" "$TIP" || die "origin/main does not descend from the installed commit $INST: not updating"
N=$(g rev-list --count "$INST_FULL..$TIP")
[ "$N" -gt 0 ] || { echo "already up to date ($INST)"; exit 0; }
g log --oneline "$INST_FULL..$TIP"
W=$STATE/src-${TIP:0:7}
g worktree remove --force "$W" 2>/dev/null || true
g worktree add --detach "$W" "$TIP"
export CARGO_TARGET_DIR=$STATE/target SUPERBOT_COMMIT=$TIP
cd "$W"
# The UI goes into botd (include_bytes! of web/dist): build it first. Lockfile + --ignore-scripts; a failed check or build stops here, before any artifact.
nice -n 10 flock /tmp/superbot-cargo.lock sh -c 'npm --prefix web ci --ignore-scripts --no-audit --no-fund --prefer-offline && NODE_OPTIONS=--max-old-space-size=1024 npm --prefix web run build' 9>&-
nice -n 10 flock /tmp/superbot-cargo.lock cargo build --release --offline -j2 9>&-
nice -n 10 flock /tmp/superbot-cargo.lock env -u MAX_WORKERS -u MAX_WORKERS_PER_BOT -u ALLOWED_HOSTS -u TELEGRAM_ENV_FILE -u AUTH_PASSWORD cargo test --release --offline -j2 9>&-
# A fresh folder of our own per run; checksums of the copies; COMMIT last, so a set without it is never complete.
STG=$(mktemp -d "$STATE/new.${TIP:0:7}.XXXXXX")
trap 'rm -rf -- "$STG"' EXIT
cp "$CARGO_TARGET_DIR/release/botd" "$CARGO_TARGET_DIR/release/botctl" "$STG/"
(cd "$STG" && sha256sum botd botctl > SHA256SUMS)
echo "$TIP" > "$STG/COMMIT"
chmod 755 "$STG"
# Built and tested: only now the older armed deploy is withdrawn, because NEW is what it would install.
if [ -n "$PENDING" ]; then
  python3 -I -B -c 'import sys; sys.path.insert(0, sys.argv[1]); from deploy import withdraw; withdraw()' "$DIR" 9>&-
  echo "withdrawn: the armed deploy of $PENDING. Nothing is armed until you run deploy.sh."
  sleep 1.1  # cron reloads on the crontab's mtime second: re-arming within the same one is missed
fi
# Only the four files prepare.sh writes are removed; rmdir fails if anything else appeared.
if [ -d "$NEW" ]; then rm -f -- "$NEW/botd" "$NEW/botctl" "$NEW/COMMIT" "$NEW/SHA256SUMS"; rmdir -- "$NEW"; fi
mv -T -- "$STG" "$NEW"
cd "$STATE" && g worktree remove --force "$W"
"$DIR/deploy.sh" --dry-run 9>&-
echo "ready: $N new commits, ${TIP:0:7}, botd $(cut -c1-12 "$NEW/SHA256SUMS" | head -1). Not armed: run deploy.sh."
