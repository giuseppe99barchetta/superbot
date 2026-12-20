# 0013: Backups are SQLite files, downloads are encrypted, restores apply at the next start

Date: 2026-12-20. Status: accepted.

## Decision

- A backup is one SQLite file made with `VACUUM INTO` (consistent with the database open in WAL), with two tables of its own: `sbk_meta` and `sbk_files` (memories and, optionally, attachments, each with its sha256). No archive format, no new dependency for it, and it opens with `sqlite3` in an emergency.
- Secrets never go in: login sessions and push subscriptions are emptied in the copy, `.env`, `vapid.key` and browser profiles are never read. On the same machine a restore keeps the current logins, subscriptions and VAPID key.
- A download from the app is always encrypted (AES-256-GCM in blocks, PBKDF2 600k rounds, the only new dependency is `pbkdf2`). Plain copies stay on the server, 0600.
- A restore is checked first (integrity, format, schema not newer than the binary, every file path from a closed list), then staged with a journal and applied at the next start before the database opens, by renames that roll back if the new database doesn't open or a crash cut the swap. What was queued in the backup is cancelled, never run again.
- Scheduled backups, retention and attachments are settings (`backup_hours`, `backup_keep`, `backup_attachments`).

## Why

- The only backup was the copy `deploy.py` makes before a deploy. A user needs periodic copies, a file to keep elsewhere, and a safe way back.
- A restore inside the running server would race with the runner, Telegram and open connections; at start nothing else runs yet.

## Limits

- `BACKUP_DIR` defaults to `DATA_DIR/backups`, on the same disk: it helps against mistakes and bad restores, not a failed disk. Copies off the machine are the download or the host's backup.
- `DATA_DIR/project/`, `knowledge/` and browser profiles are left to the host's backup.
- Only a backup from this version or an older one can be restored (`newer_schema` otherwise); an older one is completed by the usual additive migrations.
- Restoring a backup someone else made is running their code: its routines, saved prompts, Bot instructions and harnesses come back with it, and routines run again at their next time. No check of the file can make a hostile backup safe; the checks only keep it from escaping `DATA_DIR` (Bot ids and file paths), stalling the server (views refused, queries with a deadline) or bringing its own triggers (dropped; `Db::open` makes this version's). The app says so when a backup is uploaded and before a restore: "Restore only backups you made yourself. A backup holds routines, saved prompts and Bot instructions: one made by someone else can make the Bots run its commands on this server."
- A lost passphrase can't be recovered. PBKDF2 is weaker than Argon2 against guessing; a new header (`SBKENC2`) can change it.
