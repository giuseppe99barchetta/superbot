# 0035: Meetings

Date: 2026-12-25. Status: proposed.

## Context

To hear two or three Bots on one question, the user asks each, copies the answers around and sums them up alone. Tasks chained with `--after` would do it, but each brings the whole prompt with `botctl`, bubbles in the chats, the router, and Bots that can act.

## Decision

- **2 or 3 Bots, two rounds, then minutes.** In the first round nobody hears the others; in the second each answers them. A neutral secretary, with no memory and no name, on the first Bot's model, writes the minutes. The user asks, and decides (since ADR 0036 a rule may ask too, if the user turned that on). One meeting at a time, one speaker at a time.
- **They only talk, and the server makes sure.** `Adapter::talks()` says which harness can run with no tool at all: Claude Code only, for now (Codex can't turn its shell off). Such a run has no tools, MCP servers, `CLAUDE.md`, hooks or session, no token in its environment, and an empty folder. If its start doesn't say that it has no tools, or a tool shows up, it is killed and the meeting ends as `failed`.
- **A fixed cap of tokens**: 24,000 for each call, so 120,000 with 2 Bots and 168,000 with 3. Before each turn the server sets aside the most that the turn and the minutes may use; if they don't fit, it goes to the minutes. A turn that was killed counts for the most it could use. At its output limit Claude Code goes on with another call by itself, up to three times: the server kills it at the first.
- **A meeting has a place among the tasks at work**, kept from start to end under the id `-<meeting>`. So the limits, the machine's room, `active`, updates, backups and the shutdown see it with nothing new. It doesn't wait in the queue: with no place, it is refused.
- **It never starts again by itself.** After a restart it is `interrupted`, with what was said.
- **One new table**, `meetings`; a version before it ignores it.

## Limits

- While a Bot speaks its state is "at work", as for a task.
- The input is guessed from the characters. Material made only of digits or hashes can go over the guess for one call; the next ones go by what was really used.
- Bots run as the same system user as the server: a hostile one could write in the database, as before.
- A Bot moved to another harness, or deleted, during a meeting is left out of what remains.
