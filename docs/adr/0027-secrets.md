# 0027: Keys the user saves for the Bots

Date: 2026-12-23. Status: accepted.

## Context

A key pasted in the chat ends up in the database, its search index, the model's context and the harness's transcripts. Filters come after that and can miss it.

## Decision

- **The value goes from the page to a file**, `SECRETS_DIR/<NAME>.superbot-secret` (default `DATA_DIR/secrets`, folder 0700, files 0600), written whole or not at all. Never in the database, the live events, the logs, a draft or a backup.
- **Only its own files**: botd knows them by name and first line. Any other in that folder is never listed, changed or deleted, nor are the permissions of a folder that is there already: if others can open it, secrets are off.
- **The Bot gets the name.** `botctl secret run NAME -- <command>` puts the value in that command's environment and replaces it with `[NAME]` in what the command prints. There is no command that shows it.
- **Only the Bots the user ticks**, and only from a run at work: botd checks the run's own random key (`BOT_RUN_KEY`), as a `BOT_ID` alone can be written by anyone.
- **Only the logged-in user** saves, lists (names, never values) and deletes. Without `AUTH_PASSWORD` nobody does.
- **The Bot asks, the field comes with the request** (since 2026-12-24, in place of a key button always in the chat): `botctl secret ask NAME "<what for>"` posts a card and waits, as a handoff does. Its button opens the field, with the name and that Bot already set. Saving a secret, from the card or from Settings, answers the cards of the Bots that may now use it; "Saved" can't be said any other way. The run proves itself with its key, as the card offers the secret to the Bot it names.
- **The field is a text field drawn as dots** where the browser can (`-webkit-text-security`), else a password field: Chromium offers to keep what a password field held, with the secret's name as the user.
- The filters of the prompts and of the index also know these values (the index's from the next start, when what it already holds of them goes).

## Limits

- Bots share one system user: one can read the file, or print the value changed (base64, split over two lines). This guards against mistakes, not against a hostile Bot. Encrypting the file wouldn't help: the key would be with the same user.
- The command's arguments, if the shell puts the value there, show in the process list while it runs.
- A key pasted in an ordinary message, or on Telegram, is where it was before this.
- A value under 8 bytes counts for those filters only as a word of its own, so a longer number that has it inside isn't taken for it. A very short or common one ("7") keeps every passage with that word out of the search.
- One line only: SSH and PEM keys stay out.
- Backups don't hold secrets: after a restore elsewhere they are saved again. Files already in the Bots' own places aren't touched.

## Rejected

- A table in the database: it would be in every backup and in the WAL.
- Giving the value to the Bot, with a request not to repeat it.
