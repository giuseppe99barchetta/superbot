# Update and deploy

Swaps a new `botd`/`botctl` in a running install without root: waits until no Bot is working, backs up the DB, keeps `.prev` copies, checks the result and rolls back by itself if it fails. The swap runs from a user cron job, outside the service's cgroup.

Setup: copy `update.conf.example` to `~/.config/superbot/update.conf` and fill in the placeholders. `deploy.py` reads only that file. `BRIDGE_SKIP` defaults to `1` (Telegram is native in `botd`).

- `prepare.sh`: fetches `origin` in `SRC`, refuses a dirty checkout or an `origin/main` that does not descend from the installed commit, stops with "already up to date" when nothing is new, otherwise builds and tests in a separate worktree, writes `bin` artifacts, `SHA256SUMS` and `COMMIT` to `NEW_DIR` and runs `deploy.sh --dry-run`. It never arms.
- `deploy.sh [--dry-run]`: arms the swap (one cron line, removed when done). Run it only after the owner approves.
- `rollback.sh [--dry-run]`: arms the return to the previous version.
- `test-prepare.sh`: tests `prepare.sh` on throwaway git repos with a stub cargo.

State (`run.json`, `installed.json`, `deploy.log`, DB backups) lives in `STATE`.
