#!/usr/bin/env bash
# Prints the CHANGELOG.md section of a version; fails if it is missing or empty.
set -eu
# CR stripped: the Windows runner checks files out with CRLF.
notes="$(awk -v v="$1" '{ sub(/\r$/, "") } /^## / { on = ($2 == v); next } on && (seen || NF) { seen = 1; print }' "$(dirname "$0")/CHANGELOG.md")"
[ -n "$notes" ] || { echo "::error::desktop/CHANGELOG.md has no notes for version $1" >&2; exit 1; }
printf '%s\n' "$notes"
