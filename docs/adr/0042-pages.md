# 0042: Pages the Bots keep up to date

Date: 2026-12-27. Status: accepted.

## Context

A price list or a dashboard that a routine writes every day was a new file, in a new message, every day: the user had to look for the last one, and couldn't tell whether the Bot had looked again and found nothing new.

## Decision

- **A page is one HTML file with a name of its own for each Bot.** `botctl page put "<name>" <file>` writes it, always under the same name; the user finds it in Workspace, **Pages**, beside Deliveries. `page get` and `pages` give a Bot its own back.
- **In the database** (`pages`, `page_versions`, compressed), not on disk: one transaction, in every backup, and no path to check. Both tables are new, so an older version ignores them.
- **The last 10 versions.** The same text again is no version: only `at` moves, so "Checked" and "Changed" are two things.
- **Small on purpose**: 512 KB a page, 20 pages a Bot, a name of 1 to 64 characters.
- **Only the run that proves it is the Bot's writes and reads, and only that Bot's pages** (as for approvals, ADR 0025). Only the user, logged in, lists and deletes them all. Without a password there is no Pages, and a `put` says so.
- **Refused if a saved key or one of the server's own is in it**, name included. The refusal doesn't repeat it.
- **It comes out as a file**, never as `text/html` on the app's origin, and is shown by the frame of ADR 0041: still, and with scripts only where they can be shut off from the network. Where they can't, a line says so, so a chart that needs them doesn't look broken. The prompt asks for pages that make sense without scripts.
- **From the chat too.** `page put` prints a line, `File path: /pages/<id>/<name>.html`, that the Bot puts in its answer as it is. It is no path of a file: the chat shows its name, and opens the newest version in a panel beside it (over it where there is no room); elsewhere, as in the Office, it opens as a file does. The line is the one files have, so Telegram already gets the name alone, and no address. The page is read as in Pages: only by the user, logged in.
- **The live event has the id and nothing else.** A page that is open says that a newer version is there, and doesn't change by itself, with one exception: beside the chat, when the user wrote in that chat after opening it and before that version, the newest one was on show, its scripts don't run and the focus isn't in it. Then the new version comes in, says so, and gives a way back to the one before. What a routine writes while the user reads is only told.
- **Asking from the page only writes in the draft.** "Ask for a change" puts the page's line in the text field, as an attached file; on an older version that is still kept it is "Bring it back", with the words "Bring back version 12 of this page.". The user sends it. Beside the chat it goes to the Bot of that chat; from Workspace, to the Bot that keeps the page. A draft is about one page: another takes its place.
- **`page get` and `page put` take that line's path as the name.** Two Bots can have a page with one name, and the path tells them apart. For a page of another Bot both say whose it is and do nothing, or the Bot that was asked would write a second one as its own.

## Rejected

- Knowing for sure that a version answers the user's message: the page doesn't say which run wrote it. Having written in the chat stands for it, until the Bot is done.
- Changing only the data of a page: the Bot keeps its template and script in its folder and writes the whole page, without the model writing HTML again.
- A button that goes back to a version by itself: the Bot does it with `page get --version` and `page put`, when the user sends the words above.
- Addresses to share, notifications, Telegram, Office.

## Limits

- Keys are looked for as they are: one that is encoded, or written with HTML entities, passes. It is a guard against a slip, not against a Bot that wants to.
- A page deleted and written again is another one, with a new id and from version 1.
- Deleting a Bot deletes its pages. Hiding it changes nothing.
- An older version can't restore a backup made by this one, as for every new table.
