# 0032: Runs that step aside: a Bot answers while it works

Date: 2026-12-24. Status: accepted. Changes 0020 ("one session per chat") and 0021 (stdin "closes at the answer").

## Context

A conversation had one run at a time, and a run ended when its harness exited, not when it answered. Claude Code stays alive as long as a command it left in the background runs. On the main Bot most of the time the user waited was spent behind runs that had already answered; the rest behind real work.

## Decision

- A run that holds up the next message **steps aside**: it goes on by itself, and the message starts at once in a copy of the session (`--resume <id> --fork-session`). A message is still one run and one process, so its key, thread, approvals, tasks and cost stay its own.
- When, looked at once a second: at once if the run has answered and only waits for a background command (`AgentEvent::Parked`), for anything in the queue; if it works, only for the user's message, once both are `parallel_after` seconds old (`PARALLEL_AFTER`, default 10; 0 turns it all off). Two aside at most, plus the one at work. A command of the harness (`/…`) waits, with all behind it. A note left for the end of a run waits too, but holds up nobody.
- Only for a harness that can copy a session (`Adapter::forks`): Claude Code. Codex and Pi wait as before.
- `bots.session_id` belongs to the run at work. One aside never writes it, not even to say the session is lost. A copy is made only while a run is alive in that session.
- A copy says its origin's commands were stopped, or that their outcome is unknown. That is false, and a Bot that believes it does the work twice. So the prompt lists the runs still at work and says so. It is an instruction, not a lock.
- What a run says after it stepped aside is told once to the first run that starts after its end. `aside:<message>` in `kv` holds from which message on, until a session has it: a restart or a stop in between loses nothing. No new table.
- `botctl pass <id>` hands the user's message to a run aside as a note. The server takes the text from the database: a Bot still can't write a note (0021). `botctl cancel <id>` and the Stop next to it end one run; the chat's Stop ends them all.
- After an answer with commands in the background stdin stays open, so a note still gets there. It closes when the list of commands is empty: a killed command may start no other turn, and the process would live until the time limit.
- The cost of a copy starts from what its origin had cost when that run began: Claude Code carries the saved total along. It saves it when a run ends, so a copy of a copy still at work starts from 0.

## Rejected

- The message inside the run at work, like a note: its tasks, approvals and thread would be the first message's.
- Ending the run at its answer: it would kill the builds and deploys it left running.
- An empty session for the message: it wouldn't know what the user talks about.

## Known limits

- Two runs of a Bot may touch the same files, as a chat and a task with `--dir` already could.
- The time a run only waits still counts for its time limit.
