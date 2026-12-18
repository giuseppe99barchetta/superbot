#!/usr/bin/env bash
# Prepare an update: fetch, build, test, write artifacts for deploy.sh and check them with its dry run. Never arms.
# Config: $HOME/.config/superbot/update.conf (see update.conf.example). Exit 0 with "already up to date" if nothing is new.
set -euo pipefail
DIR=$(dirname "$(realpath "$0")")
CONF=$HOME/.config/superbot/update.conf
conf() { sed -n "s/^$1=//p" "$CONF" | tail -1 | sed "s|\$HOME|$HOME|g"; }  # KEY=VALUE, never sourced
SRC=$(conf SRC) STATE=$(conf STATE) NEW=$(conf NEW_DIR)
[ -n "$SRC" ] && [ -n "$STATE" ] && [ -n "$NEW" ] || { echo "update.conf: SRC, STATE and NEW_DIR are required" >&2; exit 2; }
G=(git -C "$SRC")
[ -z "$("${G[@]}" status --porcelain)" ] || { echo "source checkout is not clean: $SRC" >&2; exit 1; }
"${G[@]}" fetch origin
HEAD_NEW=$("${G[@]}" rev-parse origin/main)
INST=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["commit"])' "$STATE/installed.json")
INST_FULL=$("${G[@]}" rev-parse --verify "$INST^{commit}") || { echo "installed commit $INST not in the checkout" >&2; exit 1; }
"${G[@]}" merge-base --is-ancestor "$INST_FULL" "$HEAD_NEW" || { echo "origin/main does not descend from the installed commit $INST: not updating" >&2; exit 1; }
N=$("${G[@]}" rev-list --count "$INST_FULL..$HEAD_NEW")
[ "$N" -gt 0 ] || { echo "already up to date ($INST)"; exit 0; }
"${G[@]}" log --oneline "$INST_FULL..$HEAD_NEW"
W=$STATE/src-${HEAD_NEW:0:7}
mkdir -p "$STATE"
"${G[@]}" worktree remove --force "$W" 2>/dev/null || true
"${G[@]}" worktree add --detach "$W" "$HEAD_NEW"
export CARGO_TARGET_DIR=$STATE/target SUPERBOT_COMMIT=$HEAD_NEW
cd "$W"
nice -n 10 flock /tmp/superbot-cargo.lock cargo build --release --offline -j2
nice -n 10 flock /tmp/superbot-cargo.lock cargo test --release --offline -j2
# Written next to NEW and swapped in whole, so a failed run never leaves half an artifact set.
rm -rf "$NEW.tmp"; mkdir -p "$NEW.tmp"
cp "$CARGO_TARGET_DIR/release/botd" "$CARGO_TARGET_DIR/release/botctl" "$NEW.tmp/"
echo "$HEAD_NEW" > "$NEW.tmp/COMMIT"
(cd "$NEW.tmp" && sha256sum botd botctl > SHA256SUMS)
rm -rf "$NEW"; mv "$NEW.tmp" "$NEW"
cd "$STATE" && "${G[@]}" worktree remove --force "$W"
"$DIR/deploy.sh" --dry-run
echo "ready: $N new commits, ${HEAD_NEW:0:7}, botd $(cut -c1-12 "$NEW/SHA256SUMS" | head -1). Not armed: run deploy.sh."
