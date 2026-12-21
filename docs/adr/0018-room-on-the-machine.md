# 0018: Tasks start by the room on the machine, not by a fixed number

Date: 2026-12-21. Status: accepted.

## Decision

- A task starts if its server runs no other task, or if available memory covers its expected weight, what the running work may still take, and a margin, and memory and CPU pressure are low (`load.rs`). The old numbers (`MAX_WORKERS` and the two others) stay as optional caps; 0 = none is the default.
- The rule only decides starts. It never stops, pauses or slows running work.
- Room promised to a run that hasn't grown yet stays counted (`committed`): several starts at once can't all see the same free memory. What a run uses is read every 10 seconds from `/proc` by the `BOT_RUN` its processes inherit, as PSS.
- Several botd on one machine (one per person) coordinate through a folder, `SHARE_DIR`, without another service: `admission.lock` is held while one reads, decides and writes; `<port>.json` holds numbers only; `<port>.lock` stays locked while that botd lives, so the kernel itself takes a dead one out.
- Each instance has one kept place, and freed places go to the one with fewer tasks.
- An instance enters the folder under `admission.lock`, with its real numbers. A folder younger than 30 seconds gives no extra places: whoever ran before it was made may not be back yet.
- The lock is tried for 50 ms at most. Without it, or with numbers that can't be read, only the kept place starts.

## Why

- A fixed number is wrong both ways: 3 leaves memory unused with light sessions, and is too many with 3 builds.
- Free memory alone fails: ten starts together all see it free. One start every 20-30 seconds ignores runs that grow later. A service that hands out places is one more thing to keep alive. `MemoryMax` is a fixed limit that kills work.

## Limits

- Weight (0.75 GiB), margin (1.5 GiB) and pressure thresholds (10%, 50%) are starting values, constants in `load.rs`, to be checked on real use.
- Running work can still outgrow the memory together: the kernel then kills a process. With systemd set `OOMPolicy=continue`, or one killed process stops the whole service.
- Conversations are counted but never held, so many at once can go past the rule.
- `MemAvailable` is the machine's: a container with its own memory limit needs the caps.
- An instance that writes false numbers can take away the others' extra places, never their kept one.
