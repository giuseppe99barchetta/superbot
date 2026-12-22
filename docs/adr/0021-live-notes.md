# 0021: Notes: the user can correct a Bot while it works

Date: 2026-12-22. Status: accepted.

## Context

A message sent to a busy Bot waits for the run to end. To correct a run, the user had to stop it and write everything again.

## Decision

- A note belongs to a run and lives in its own table, not in the chat. States: `sent`, `read`, `missed`; one that waited for a next run points to it. `read` is written only when the harness itself says it read the note.
- What a harness can do is its adapter's answer (`steers()`), and the UI says it before the user sends:
  - Claude Code reads stream-json on stdin, which stays open while it works. It takes a note between two steps, and repeats it back when it does (`--replay-user-messages`): that is the `read`. A note during its last answer gets a second turn of the same run.
  - Codex (`codex exec`) and Pi can't. The user chooses: the note waits for the end and starts a run by itself, or the run stops and starts again in the same session with the note.
- A run that gave its answer takes no more live notes (409), and stdin closes, so a late note can't keep it alive. A note nobody read in 60 s after an answer ends the same way.
- A note is only text for the Bot, marked as one. It never answers a card or approves anything. Only the user can leave one: a Bot's token gets 403.
- A note a run left unread is `missed`, the user is told, and one click makes it a message to look at and send. It is never sent again by itself: after a crash nobody knows what was read.
- Of a task, the run that goes on is a new task that continues the first: whoever waited for the first waits for that one.
- `live_notes` (`LIVE_NOTES=0`) turns the open stdin off: Claude Code then starts exactly as before, and takes notes like the others.

## Rejected

- Codex's app-server, which can steer a turn: another protocol for the whole adapter, for this alone. To look at again if the restart proves too slow.
- Notes as chat messages: they would be answered, counted as unread, and queued.
- Sending a missed note again alone: the Bot could do the same thing twice.
