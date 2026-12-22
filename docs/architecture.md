# Architecture

A self-hosted Grok Bot alternative that runs on any agent harness. The decisions are in [adr/](adr/); how each part works is in [backend.md](backend.md).

## Harness agnostic

The harness is the agent that does the work: Claude Code, Codex, or Pi. We do not build our own agent loop. Each harness has one adapter in `server/src/adapters/`. An adapter only:

- starts or resumes a session for a Bot
- sends a message in, with the Bot's instructions and memory
- streams events out (text, tool calls, usage, done)

Everything else is shared and never knows which harness is running. Planned: Grok Build, Hermes Agent.

## Parts

- **`botd`** (Rust, `server/`): owns Bots, chats, tasks, memory, projects, routines, approvals and backups. One process, SQLite, no other services.
- **`botctl`** (Rust): the command Bots use to delegate, ask, remember, search and request approval. A CLI, so it works from any harness.
- **Web app** (`web/`): a thin Svelte + TypeScript app, built by Vite and embedded in `botd` ([ADR 0006](adr/0006-frontend-svelte.md)).
- **Computer**: the server itself. All Bots share one Linux user and one workspace; each can have its own screen and browser ([computer.md](computer.md), [ADR 0003](adr/0003-computer.md)).
- **Desktop app** (`desktop/`): a Tauri window on the web app ([ADR 0008](adr/0008-desktop-shell.md)).

One user per server: there are no accounts. Several people on one machine each run their own `botd` as their own Linux user.
