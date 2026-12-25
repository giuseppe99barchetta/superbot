# 0034: Replay in the Office

Date: 2026-12-25. Status: proposed. Part of the Office (ADR 0030), so off by default.

## Context

"What happened while I was away?" is answered today by the Bridge, for the current day, as a map and rows. The Office shows only now. Since ADR 0030 botd keeps what each run did, as one word with its time, for 30 days.

## Decision

- **A time bar under the scene**, opened by "Replay" in the head: today, last night (22 to 8), yesterday and the five days before, or "While you were away" when this browser last showed SuperBot half an hour ago or more. Play, pause, the moment before and after, a slider, and amber and red marks where you were asked and where it failed.
- **The same code as live.** `lib/replay.ts` rebuilds the data as they were at a time and gives them to the same functions (`at`, `statusOf`), so both offices, and the counts of the Bridge, agree. It is pure and has tests. No model is called.
- **What happens gives the pace, not the clock.** The replay goes from moment to moment, two a second. Things close in time share one, empty hours take none, and a question or a failure always has its own. A day has at most 180 moments, so it lasts a minute and a half; only more questions and failures than that make it longer.
- **It can't be taken for now.** "Replay" and a frame stay on show, live news doesn't change the scene, the card has nothing that acts, and files can't be dropped. Who needs you now is still told in the head; that button goes back to now.
- **No new route.** `/api/day` gives the words only when asked (`activity=1`), so the Bridge doesn't carry them; `/api/tasks?all=1` takes `until`, so a past day has its own 1000 tasks. Both are only for the user, as before.

## Limits

- A run from before the words were kept, or beyond the last 20,000 of the period, is only "At work".
- Pauses for a limit and missing harnesses aren't kept, so they aren't shown.
- Bots are those of now: a deleted one is only in the text, a new one sits idle before it was made.
- The period ends when you opened the bar; what comes later is in the live office.
- Six days back, though the words are kept for 30: `/api/day` gives a week at most.
- "While you were away" is about this browser, not about all your devices.
