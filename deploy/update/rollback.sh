#!/usr/bin/env bash
# Rollback manuale alla versione precedente (binari e bridge .prev, verificati sull'inventario del deploy).
# Aspetta che nessun Bot lavori, annulla la coda, e non ferma il servizio se non può dimostrare che è inattivo.
#   rollback.sh [--dry-run]
set -euo pipefail
exec "$(dirname "$(realpath "$0")")/deploy.sh" --rollback "$@"
