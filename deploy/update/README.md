# Update and deploy

Swaps a new `botd`/`botctl` in a running install without root: waits until no Bot is working, backs up the DB, keeps `.prev` copies, checks the result and rolls back by itself if it fails. The swap runs from a user cron job, outside the service's cgroup.

## Setup

Copy `update.conf.example` to `~/.config/superbot/update.conf` and fill in the placeholders. `deploy.py` reads only that file; `prepare.sh` reads it through `deploy.py`'s parser. `STATE` must be a folder of its own (no symlink, not containing the install, the data, `SRC` or `HOME`, not inside `SRC` or inside another deploy state folder) and `NEW_DIR` must be exactly `STATE/new`. `BRIDGE_SKIP` defaults to `1` (Telegram is native in `botd`).

It needs `python3` 3.11+, `cron`, and a systemd service with `Restart=always`. `NOTIFY` is a command of yours that gets the message as its only argument and must exit 0, or the deploy never closes: use `/usr/bin/true` if you don't want messages.

`prepare.sh` builds offline: when an update brings new Rust crates it stops with "no matching package" or "failed to download". Run `cargo fetch --locked` once in a checkout of that commit, then try again.

## First run

`prepare.sh` compares `origin/main` with the commit in `STATE/installed.json`, which `deploy.py` writes after each successful deploy. Before the first update with a new `STATE`, create it from the commit that is running now: copy `installed.json` from the previous deploy's state folder, or write `{"commit": "<sha of the running build>"}`. Without it `prepare.sh` stops.

## Commands

- `prepare.sh --expect <sha>`: `<sha>` is the full sha of `origin/main` that was reviewed and approved. It fetches `origin` in `SRC`, and stops before building anything if `origin/main` is not that sha, if the checkout is dirty, or if `origin/main` does not descend from the installed commit. Nothing new: "already up to date", exit 0. Otherwise it builds the web app (`npm ci --ignore-scripts` + `npm run build`: type check, tests, Vite) and then builds and tests in a separate worktree, writes `botd`, `botctl`, `SHA256SUMS` and `COMMIT` into a new folder and publishes it as `NEW_DIR`, then runs `deploy.sh --dry-run`. It never arms. It holds `STATE/deploy.lock` for the whole run. If an older deploy is armed and still waiting, it is paused during the build and withdrawn only when the new artifacts are ready: a failed build leaves it armed. The installed version and its `.prev` copies do not change, so `rollback.sh` still works. It stops if the crontab has a line with the same `TAG` from another folder. Then nothing is armed until you run `deploy.sh`. It refuses to start if that same commit is already armed, or if a deploy is past the wait or a rollback is pending.
- `deploy.sh [--dry-run]`: arms the swap (one cron line, removed when done). Run it only after the owner approves.
- `rollback.sh [--dry-run]`: arms the return to the previous version.
- `test-deploy.py`: tests `deploy.py` on a throwaway install with a fake service, crontab and notify command.
- `test-prepare.sh`: tests `prepare.sh` on throwaway git repos with stub cargo, crontab and `deploy.sh`.

Order: read the diff `installed..origin/main` → `prepare.sh --expect <that sha>` → approval → `deploy.sh`.

State (`run.json`, `installed.json`, `deploy.log`, `deploy.lock`, DB backups) lives in `STATE`. Each finished deploy keeps the last 5 DB backups and deletes the older ones.

The build runs the new code (npm and build scripts, tests) as the calling user, with its access to the data and credentials: that is why only an approved sha is built.

## Waiting

An armed deploy does not expire: it stays armed until no Bot is working, also across a reboot. After `WAIT_MAX_MIN` it sends one notice. All checks run again right before the swap; the DB backup and the copies are redone if older than 10 minutes. It still stops, with a notice, if the installed files changed during the wait or after 5 errors in a row (for example a full disk). A rollback still gives up after `WAIT_MAX_MIN` and leaves the new version.

If the cron line disappears (crontab replaced), run `deploy.sh` again: it puts the line back. To drop a waiting deploy without a newer one, only while `run.json` says `wait` or `prepared`: `flock STATE/deploy.lock sh -c 'grep -Eq "\"phase\": \"(wait|prepared)\"" STATE/run.json && rm STATE/run.json'`; the cron line removes itself within a minute.

## From the app (botd)

Set `UPDATE_DIR` in botd's `.env` to this folder (absolute path); botd reads `STATE` and `SRC` from the same `update.conf`. Settings → Updates shows the running commit, the new commits on `origin/main` (checked at most once an hour) and an Update button, also while an older commit is armed and waiting (the new one replaces it); `botctl update` asks the user with an approval card first. Either way botd runs `prepare.sh --expect <the sha shown>`, then `deploy.sh`, and shows the phase (`GET /api/update`). Output goes to `STATE/update.log` (the four before: `update.log.1` to `.4`); when it fails, Settings → Updates shows the step and the last lines, without those that may hold a secret. The build runs inside the service's cgroup: a restart of the service while it prepares stops it, and nothing is armed.

## Queue

The previous version does not know tasks: a queued `peer` message would run in the Bot's main conversation. If a rollback stops because of the queue:

1. the service stays on the new version (new files, no signal);
2. cancel the queued tasks from the app or with `botctl` until `SELECT count(*) FROM messages WHERE role='peer' AND status='queued'` and `SELECT count(*) FROM tasks WHERE status='queued'` are both 0;
3. run `rollback.sh` again.

If the new version does not answer, the owner decides: with the service stopped (needs root), set the queued rows of both tables to `cancelled`, then `rollback.sh`.

## Service stuck

The new version runs but does not answer: the script does not stop it (it cannot prove it is idle) and does not change the files. The owner decides:

1. stop the service (needs root);
2. check the queue as in "Queue", in the DB;
3. put back the `.prev` of `botd` and `botctl` (`cp -p X.prev X`), checking the hashes against the inventory in `run.json`;
4. start the service.

## Back to the bridge

Only for installs that still had the separate Telegram bridge (`BRIDGE_REPLACE=1`). After a rollback the bridge restarts from its old offset (`botd` never writes its `state.json`): at most the last unconfirmed batch arrives twice. Parts `botd` had not sent yet stay in the DB: list them and send them by hand.

```
sqlite3 <data-dir>/app.sqlite "SELECT id, state, substr(text, 1, 60) FROM telegram_out WHERE state IN ('pending', 'sending', 'uncertain')"
```

If the bridge's cron line was not removed (notice "ATTENZIONE"): `crontab -e` and comment out the `superbot-telegram` line.
