# 0031: The changes of a task

Date: 2026-12-24. Status: accepted.

## Context

A finished task left a text, a cost and a folder. To see what it really changed, or to ask for a correction on a line, the user needed a terminal.

## Decision

- **git tells, not the Bot.** The task's card lists the files and their lines, committed or not, read from its worktree when the card is open. Nothing is stored, so there is no migration, and a backup is as before.
- **Only a task with a repository of its own** (`--repo`, and what goes on with it). A review that works in the same folder (`--dir`) shows none as its own, only the way to them: a comment there would reach the wrong Bot.
- **Where the work starts** comes from the log git keeps of the folder's HEAD: back over the commits made there, to the first that wasn't. A comparison with `main` would show nothing once the work is published, and the commit the folder was made from would show what others did in between.
- **A line takes a comment, Fix sends them all** as one new task that continues the last of the chain: same Bot, session, folder and request. So its asker hears the result, and can go on with it. While the work goes on it is refused (409).
- **Only the user, logged in.** A Bot's token gets 403, also with a task of its own, and no password means no changes on show.
- **An approval shows the way to them** (2026-12-25): on the card, wherever it is, "Work in this request" has a button for each piece of work of the same request (ADR 0020), which opens the changes in a window over where you are. Closing it leaves the question as it was, and its answers do nothing for 0.4 s more. So does the Office, under the job that just ended, and the card of a review, which leads to the task it looked at.
  - **It never says "what you are approving"**: nobody knows which task an approval is about. The window says whose work it is, when it ended, and that the folder is as it is now.
  - **git is asked at the tap**, never to show the button: no number of files or lines on it.
  - One button for each folder, for the last task that worked there; three at most, then the way to the request. No new route: `changed` in `lib/changes.ts` finds them in the tasks the page has.
- **Limits**: 500 files in the list, 2000 lines and 1 MB for a file, 1000 characters for a line, 10 s for each git command. What is left out is told.
- **Secrets**: files made to hold them (`.env`, keys, credentials) are listed, never shown. In the others, a line that looks like one, or holds a value the server knows, is replaced before it leaves the server. The same rules as the update's log and the memory search.

## Limits

- The page has the tasks open or ended in the last 24 hours. When the one the folder was made for is older, there is no button, and the changes are in its card, on the Bridge.
- The rules for secrets are a second guard: they miss some, and hide some harmless lines about tokens.
- An old card shows the folder as it is now, with what later tasks did there.
- When the folder is cleaned up, its changes can't be shown any more. git forgets the log of a HEAD after 90 days.
- Work done in a merged branch of someone else shows too.
- Work that is on main, once the folder takes newer work of others from there, is under theirs: the card shows only what is made after.
