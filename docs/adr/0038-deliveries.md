# 0038: The files the Bots delivered

Date: 2026-12-26, amended 2026-12-27 (those of one Bot). Status: accepted.

## Context

A Bot's report, picture or page was in the message that named it, and nowhere else: to find it again the user had to remember which chat it was in. And in the answer that reached another Bot's chat, the file was looked for in that Bot's folder, and wasn't there.

## Decision

- **A delivery is a file a Bot named in an answer of its own**, on a line `File path: /absolute/path` or `Send file: /absolute/path`. No folder is searched and nothing is guessed. A line in a code block or a quote is an example.
- **The prompt says so** to every Bot: copy it to your attachments, and put its `File path:` line in the answer. Before, only `Send file:` was taught, and only for Telegram.
- **No table.** `GET /api/deliveries` finds the answers with the full-text index of the messages, a page of 50 at a time, and the disk says whether each file is still there. So there is no migration, and old answers count too.
- **Only the Bots' own answers** (`role = 'bot'`). The same text is also in the task and in the message that takes it to who asked: it would come out three times.
- **One row for each file**, the last time the Bot that made it gave it. Its path tells which Bot that is; in the shared outbox, where it doesn't, it is the first that named it in the request.
- **Left out without a word**: a file the user sent and a Bot then named (the user named it first, in a message or in a note), secrets (by the rules of ADR 0031 and Telegram's together), hidden files, whatever is outside the Bots' attachments and the outbox, links, and files with a second name.
- **A file that is gone, or over the 10 MB the browser gets, is in the list** and says so. It doesn't open.
- **One list, by day**, in Workspace, and the last three in the card of the Office's bookcase. Not a grid: most are documents, and would all look the same. Read when it opens and on "Show older", never by itself; not when looking back, nor on a wall.
- **Those of one Bot** (2026-12-27), in its card in the Office: `?bot=`, by the same rules and with the same login. They are the files it made, not the ones it passed on; the answers that can't name one are left out before the page is cut, so a page isn't full of the others'.
- **The path tells whose a file is, in the chat too.** The chat reads the lines by the same rule.
- **Only the user, logged in.** A Bot's token gets 403, and no password means no shelf.

## Limits

- A page is 50 answers, not 50 files: it may have few or none, and "Show older" is still there. At most 20 files count for one answer.
- A thumbnail is the file itself, so a picture over 2 MB has an icon.
- A file written again under the same path shows as it is now.
- The rules for secrets go by the name, not by what is inside.
- A Bot that doesn't write the line delivers nothing here; its text is in the task as always.
- Deleting a Bot deletes its messages and its files, and they leave the shelf. Hiding it changes nothing.
