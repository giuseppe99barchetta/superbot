# 0040: The Bots' actions, watched before anything asks

Date: 2026-12-27. Status: accepted.

## Context

"Ask before you publish" is a rule in a prompt: nothing enforces it, and nobody knows how often a Bot does such a thing. Making the server ask needs an answer first: how many cards a day would that be, and for what?

## Decision

- **`guard_mode`**, 0 by default. 1 only watches. Asking (2) is a later step and isn't accepted yet. Only the user changes it, and a restore turns it off.
- **No hook.** The list comes from the tool events every run already sends. The harness starts with the same arguments and environment, and nothing waits for the list: it can't stop or slow a run, by construction. Classifying is a pure function of the command; the row is written on another thread. An error there goes to the log and the run goes on.
- **Six kinds**, told from the whole command (`guard.rs`): `publish`, `root`, `remote`, `system`, `connector`, and `delete`, which would never ask. Anything else isn't kept.
- **Only our own words are kept**: a fixed one ("git push"), the name of a connector's tool, a project's id. Never a command, an argument, a path or an address, nor a hash of one: a short secret could be found by trying.
- **One row for each call**, `UNIQUE (run, call)`: what would ask comes first. `decision` is `would_ask`, `free` or `seen`. Rows go after 30 days.
- **Free pushes.** The user can say that a project's pushes are fine (`projects.push_free`). It counts only for a push that is certain: from the run's folder or from a path written in full, in the same repository (so also from a task's worktree), to `origin` or no remote, with nothing forced or deleted and only flags known to be harmless. Any variable or doubt would ask. Another folder for the project takes it back.

## Rejected

- A hook that reports each tool: it adds a wait to every call and a thing that can break, to learn what the server hears already. It belongs to the step that asks.
- Keeping the command, or its hash, to look at later: it has tokens and addresses in it.
- Freeing `gh` too: in a fork, `gh pr create` may go to the repository it comes from.

## Limits

- The list isn't complete, and Settings says so. It misses scripts and programs, commands encoded or in a variable, a harness that a Bot starts, the checks of routines, what is done on the screen. Pi isn't watched. If botd is killed, the last rows may be lost.
- A row says that the Bot started something, not that it worked.
- A command with several actions counts as one.
- Codex doesn't say in which folder a command starts, and Claude Code goes on from where the last `cd` left it: such a push is free only with its path written out.
- All Bots are one Linux user: a Bot could change the list. It finds mistakes, it proves nothing.
- A run that began with the switch off isn't watched. Turning it off counts at once.
