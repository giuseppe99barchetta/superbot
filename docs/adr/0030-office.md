# 0030: The Office

Date: 2026-12-24, amended 2026-12-25 (no longer read-only; things that tell something; several jobs of a Bot; what failed; how long; unread replies; follow a request; wall mode; meetings; dismissing what failed; one person for each job). Status: proposed (prototype). Off by default.

## Context

The Bridge says who works on what, in rows and lines. A picture says it at a glance, if it never lies: a Bot that "types" while it waits is worse than no picture. Ready-made pixel offices exist, but they bring a second server, their own idea of an agent, or art we can't ship.

## Decision

- **A view of the web app**, "Office", next to the Bridge. No new service, route or dependency (one column and two tables, below; one route, to dismiss); no model call. It is a setting, off by default, and needs `AUTH_PASSWORD` to be turned on.
- **botd tells one word about each run** (`server/src/activity.rs`): the adapters say when a tool starts and when it ends, a table turns the tool and its command into a word like `testing`. The command itself never leaves the server that way. An unknown command is "at the terminal", never "coding"; one that writes only documents (`.md`, `.txt`, `.csv`, `.log` and the like, by the ending of the name) is "writing".
- **The words are kept for 30 days** in the table `activity` (run, Bot, word, time): a row at a run's start, one at each new word, and `end`. The replay reads it (ADR 0034). A run cut off by a crash has no `end`; the notice of the next start has the time.
- **Only the development room codes**: elsewhere, changing files of any kind is called by the room's trade (server "configuring", homelab "automating", creative "designing", all others "writing"). The page decides it (`craft` in `lib/office.ts`); the server's word stays the same.
- **Everything else was there already**: states, tasks, cards, limits. `lib/office.ts` turns them into one state for each Bot, first match wins: offline, needs you, in a meeting, at work, limit, failed, done, idle. It is a pure function, with tests.
- **A passage of work is shown once, and only if it happened while you were looking.** After a lost connection or a page that slept, people are simply where they are now.
- **Canvas 2D, drawn from code**: people, furniture and rooms are ours, there is no image file. Words are HTML, so they can be read, zoomed and spoken. Pan and zoom are CSS transforms.
- **It draws only when needed**: 30 frames a second while somebody walks, 8 while somebody works, 2 when all rest, none when hidden, closed, offline or in low power.
- **Rooms come from the Bot's name and the primary flag**, so new or renamed Bots find a desk. No match: the open space.
- **A Bot can have a person's name, in here only** ("Ada · Developer"): `bots.person`, a column an older version ignores. The Bot's own `name` stays what the others, the memory and the tasks use, and a Bot's token neither changes `person` nor reads it. The user types it in the card or takes one at random from a list in the page (`lib/names.ts`); nobody gets one unasked.
- **You act from the card, never from the drawing** (2026-12-25: until then the Office was read-only and sent you to the Bridge). In a Bot's card you answer what it asks, write to it, attach a file, stop its run and see its screen. No second set of rules: the questions are `QuestionCard`, the notes and Stop are the Bridge's (`RunActs`), a message is the draft of the Bot's chat, sent by `store.send`.
  - **A tap on a person only opens the card.** Approve is a button and always asks first, with the whole text, as everywhere. For 0.4 s after the card opens, or after a question or a job comes or goes, its answers, Send and Stop do nothing: the second tap of a double tap lands on nothing.
  - **What you write goes where the card says before you send it**: to a Bot at work a note to that run, each of its runs with its own; to a Bot at rest a message, which answers its open question if there is one. Words that were there before the question came don't answer it. A Bot that can't take a note while another job waits for it gets a message too, and so does one at work that has a draft of yours.
  - **A file only waits in the draft or the note**, from the button or dropped on a person. Sending is always a gesture of its own.
  - **The screen is in the card and nowhere else**: it can show private things, so never in the scene. It is read every 15 s while the card is open; one that is off stays off until you press "Open screen".
  - **What failed is told for 24 hours**: the head counts the failed tasks by the Bridge's rule (no chat answers, no hidden Bots), and each press opens the card of the next Bot. Its card has all of them, with the first line of the reason, the way to the task and Retry (`POST /api/tasks/:id/retry`, with the same 0.4 s pause). A retried one stays counted, as on the Bridge.
  - **A failed answer in a chat is told like a failed task**: at the desk for an hour, in the card for 24. The Office used to take the app's own mark (`attention: "err"`), which stays until the next answer: a Bot you don't write to looked failed for ever. Now the Bot's view has `failed: {run, at}`. The mark itself, in the sidebar and on the Bridge, still stays until the next answer, or until it is dismissed; a Stop by the user is no failure and leaves none.
  - **What failed can be dismissed**, one by one in the Bot's card or all together there and in "Everyone": then it is nowhere in the Office, on any device, nor in the replay, which still shows the work. The Bot's mark ("Last answer failed") goes too, in the sidebar, its chat and on the Bridge. It isn't deleted: tasks, messages, the Bridge's log and Activity stay as they are. `POST /api/failed/dismiss` keeps Bot, run and time in the table `dismissed` for 30 days (longer while the chat still ends with that failure, or the mark would come back), which an older version ignores; only a failure up to that time is dismissed, so the next one shows. No undo: the task is still in Tasks. A routine that failed or was missed isn't a job: the calendar tells it for its day.
  - **What a job changed is one tap away** (ADR 0031): on an approval and under the job that just ended, in a window over the Office that opens only when you ask. File names and code are in it and nowhere else in here; not in the replay, nor in wall mode.
  - **A finished job can be handed on** ("Hand on a job…", under the last 24 hours): you pick the job and a Bot, and its card opens with a draft that names the task and how to read it (`botctl task <id>`). Only you send it. It opens a new request in the same project, also when that Bot has a question open or a draft for another thread: an approval given for a whole request (ADR 0025) covers whoever works on it, and must not pass on with the job. So "Follow the request" doesn't join the two; the number is in the message. A task with no title gives only its number, an answer in a chat has none and isn't offered, nor is a stopped job. Not in the replay, nor in wall mode.
  - **What isn't known has no row** in the card. "Everyone" starts from who needs you, then who failed; the order is made when it opens and stays while you read.
  - The Bridge stays complete: the Office is never the only way to do something.
- **Seven things of the rooms tell something true** (`lib/officethings.ts`, pure, with tests): the board the queue, the battery the usage left, the racks the machine, the calendar the next routine, the little house the last backup, the bookcase the jobs finished in 24 hours, the table the meeting. Seven at most.
  - **Quiet when all is well**: still and mute. The label shows by the pointer, the focus or a tap, and by itself only when something is wrong. A tap opens a card with the details and the way to the full view.
  - **What isn't known is said to be unknown**: an empty battery, no estimate; a window that began again after its last reading isn't known either.
  - **No new route and no new timer.** They use what the app already reads. Only the routines are asked for, once for each Bot when the Office opens, then when a routine changes or one is due; the CPU only while the card of the racks is open.
  - Looking back (ADR 0034) only the queue and the finished jobs are there: the rest isn't kept.
- **One person for each job** (2026-12-25; until then one bubble had a word for each job): a Bot with three jobs is three people, with the same looks and a number ("Developer 2"), each at its own desk with its own word, question and card. They aren't Bots: `staff` in `lib/office.ts` makes them from the jobs the page already has, and nothing outside the Office knows of them. No new data from the server.
  - **A job stays with who has it.** When it ends, that person and its desk go. When the Bot's own ends, the next one's goes on at the Bot's desk, and a card that was open follows it: the last to stay is always the Bot. After a reload the oldest job is the Bot's own.
  - **A desk is there only if it is somebody's**, so one more job brings its own and takes it away. The Bots sit first, so nobody loses a desk. 17 people at most, on a phone too: a job with no desk left is told in the Bot's bubble and card, as before.
  - **The card of one more person has only its job**: what it asks, notes, Stop, facts. The screen, messages, the day and the name are the Bot's, one tap away ("Also"). A question whose run is over is the Bot's.
  - A turn in a meeting is a job too: who has work goes on with it at its desk, and one more of it speaks at the table.
- A run that stepped aside (ADR 0032) tells what it does from the first load: `aside` in a Bot's view has `does` and `doesSince`.
- **How long shows once it is long**: after 15 minutes at the same word, or waiting, the bubble says "Testing 48m". Only the time, no judgement, and never of a Bot that rests, ended or failed. On a small screen the time takes the place of the hidden word; at the smallest size only the sign is left.
- **A letter on the desk of who wrote to you**, while the Bot's `unread` is on: the same mark as in the sidebar, which a phone doesn't show here. The button of the person says "unread reply", the card has "Read its reply", which opens the chat; only that marks it as read. Not one word of the reply is in the Office. Looking back there are no letters: what was unread then isn't kept.
- **Follow a request**: one card says who has it, who comes next and why it waits, what came before, and in one line where it stands: "Developer has it, then Reviewer", "Reviewer waits for you", "Nothing is open. Developer failed at 10:32". You get there from a Bot's card and from the queue.
  - **A request is its thread** (ADR 0020): the server says of each job, chat run and question which one it belongs to. `lib/officeflow.ts` puts them in order, pure, with tests. No new route, request or timer, and it acts on nothing.
  - **While its card is open only its people are lit**: the others fade in the drawing, never their words, and the lines are the request's own. With nothing open, or only a hidden Bot at it, nobody fades.
  - "Nothing is open" isn't "finished": the server doesn't say when a request is. What failed, or a review that asked for changes or a decision, is told until that Bot does something more of it, or somebody reviews it again.
  - It has no title: a request's title is the user's own words, and those stay in the chat.
- **A meeting (ADR 0035) is held at the table of the meeting room**: its Bots walk there, only who speaks has a bubble, and nobody speaks while the minutes are written. A Bot with work of its own does it at its desk, and one more of it comes to speak. While it lasts, who waits for another Bot waits at its own desk.
  - **The table says who speaks and which turn it is**, then when the last meeting was. Its card, and that of each Bot in the meeting, open the meeting's own window: there you read the minutes and there you stop it. The question and what is said are never in the Office.
  - No new route: `GET /api/meetings/{id}` once when it begins, the list when none is at work, no timer. Who speaks comes with the turn (`meeting` events): they go round in their order. A message to who is in a meeting goes to its chat, never into the turn.
  - Looking back there are no meetings: when each turn was isn't kept.
- **Wall mode, for a second monitor**: full screen with no commands, the time, and the view that goes slowly to who starts, waits, stops or ends (one at a time, who needs you first, 15 s each), and back to the whole office for 15 s after each one.
  - **Only who works and who waits is on it**: names, rooms, bubbles. No titles, no words of anybody, no Bot's screen, no letters, no labels of the things, and the battery is empty as when it isn't known. Messages wait until you leave. A shortcut leaves it before it opens anything.
  - **Esc or a tap anywhere leaves**, and nothing in it acts. The button that says so hides after 5 s and comes back when the mouse moves or a key is pressed.
  - **It is a view, not a lock**: one tap and the whole app is there, signed in as you. On a tablet that others can reach it needs a read-only access first, which doesn't exist.
  - With animations off, reduced motion or low power the view stands still on the whole office. The screen stays on where the browser allows it (Screen Wake Lock: a secure page, no low battery).
  - No new route, request or poll; one timer, on the minute, for the clock.
- **"Whole office" on a phone goes from the whole width to all the rooms, and back.** All the rooms means the smallest size, one screen point per pixel: at 390 x 844 all the Bots of a normal day are in sight.

## Limits

- Typing while a job ends closes the note under your fingers: the words stay in the card, to be sent as a message from the chat.
- With the keyboard open on a phone the card takes the whole stage. Tried in Chromium with a shorter window, not on a real iPhone.
- On a small screen the names are cut to the first one, and where two lines don't fit the role is only in the card.
- A short tool stays on for 0.9 s, or it could not be read.
- Whom a Bot waits for is named only when there is one possible answer.
- The machine's numbers are as old as the app's own look at them (a minute), the usage 5 minutes. A routine that failed or was missed calls for a day.
- A person at the meeting table can stand in front of part of the board.
- In the scene a failed job shows for an hour, then the Bot rests; the head and its card keep it. A retry of the model's API shows as work, not as a limit.
- A request shows what is open and what ended in 24 hours. A job tied to the wrong thread shows in the wrong request. Why a job waited isn't kept: looking back, only what it comes after is told.
- Tokens of a job are known when it ends. The context is known for Claude only, with no percentage: its size isn't.
- On a phone lower than 844 points the last rooms stay under the tools even at the smallest size: smaller, the names would cover each other.
- Two jobs of one Bot in the same request that ask you something at the same moment: each question shows once, but maybe at the other one's desk. The server doesn't say which run a question is of.
- 17 desks (20 on a phone). More Bots than that stay in the lounge, and beyond its 7 places they stand on the same spot; "Everyone" lists them all.
- With one harness that doesn't tell the end of a tool, its last word would stay until the next one.
