#!/usr/bin/env bash
# Deploy di SuperBot P0 senza root. Configurazione: solo $HOME/.config/superbot/update.conf (esempio: update.conf.example).
#   deploy.sh --dry-run | deploy.sh | (da cron) deploy.sh --cron
set -euo pipefail
DIR=$(dirname "$(realpath "$0")")
cd /
exec /usr/bin/python3 -I "$DIR/deploy.py" "$@"
