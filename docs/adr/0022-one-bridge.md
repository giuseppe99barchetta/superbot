# 0022. One Bridge

Accepted

## Context

Four places told the same day: Today, the Bridge, Tasks (list, board, timeline) and the activity log of Workspace. Each counted on its own, so their numbers could disagree, and a task looked different depending on where it was opened.

## Decision

- The Bridge is the one page for what runs, what waits for you, what came back and what it cost. The menu has Bridge, Search chats and Workspace. Today, Tasks and Workspace > Activity are gone; a saved history entry of theirs opens the Bridge.
- Every number comes from the same jobs, at the same time, as the map, the lanes and the list (`lib/bridge.ts`). A number shows exactly the rows it counts. Live, the cost is `/usage` since midnight; looking back, it is what was over by then.
- A Bot, a task and the usage open in one panel, in the place of the decisions. Every link to a task leads there. On a phone the panel is the page, with one history entry: Back closes it.
- Looking back answers, stops and retries nothing.
- "What's happening" is one more such panel: what waits for you, who works, what is queued, the routines still to run today and an armed update with what it brings. It is always about now, and only links to where you act.

## Consequences

- The board and its drag and drop have no replacement, and neither has the browser's own log of runs. The task list goes back 7 days; Statistics covers longer periods.
- No server change: tasks, day, usage and limits are read as before.
