# 0020: Threads: every message belongs to the request it came from

Date: 2026-12-22. Status: accepted. One session per chat: changed by ADR 0032.

## Context

A chat mixes answers to different requests. What links a result to its request was already stored (`reply_to`, `tasks.origin_id`), but had to be walked up every time.

## Decision

- `messages.thread_id` is the id of the message that opened the thread. A user's message opens one unless they chose another; a routine's always does. The rest inherits: a bubble from what it answers, a task from where it was asked, a result from its task, an answer to a card from the card. A retry stays in its task's thread. No model groups anything (changed by ADR 0024: the Bot may place a new request).
- One function inserts messages, so none is left without a thread. At every start `Db::open` fills the missing ones: old rows, and those an older version wrote after a rollback. A missing or wrong parent gives the message its own thread, never an error.
- Threads are only for reading. A Bot keeps one session per chat, and `root()` still decides where results go and which sessions may go on.
- A question or handoff card closes when the user writes in its thread, not anywhere in the chat. From Telegram, a reply to a Bot's message goes on in that message's thread; any other message chooses none, and still closes it. Cards up to `kv threads_since` keep the old rule, so an upgrade reopens nothing. The user can dismiss a card. A closed card takes no answer, and a handoff never closes this way while its run goes on.
- Known limit: if an older version writes after a rollback, the next start moves `threads_since` to its last message. The old rule then also covers the cards this version made before the rollback: one left open closes if the user wrote anything after it. Nothing is lost, and the question can be answered with a message.
- When a message goes on with a thread that isn't the last the chat was about, the Bot gets one line before it with that request's title. The stored text is the user's.

## Rejected

- Threads worked out at every read: recursive queries, a slow filter.
- An SQLite trigger: complicates restoring and checking backups.

## In the browser
- The chat stays in time order: a coloured line in the margin and a title say which thread each piece belongs to. Results and in-between bubbles fold into one line; the user's words, cards, errors and the last bubble of each turn never do.
- With fewer than two threads none of this shows. The composer always says where the message goes, and a new thread is the default.
