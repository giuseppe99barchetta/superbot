# 0026: What is left for the user, on the Bridge

Date: 2026-12-23. Status: accepted.

## Context

"Where do we stand?" had no place to look. Open cards are on the Bridge, but work put off isn't a card: it lived only in the main Bot's memory. "Later" on a card is only in that browser and has no date.

## Decision

- **A table, `pending`, that Bots fill** with `botctl pending add`; the main Bot's instructions say when. The user does it, puts it off, drops it or closes it.
- **"Put off" is not a state**: it is `open` with a day in the future. When the day comes it is to do again by itself, also after a restart, with no job and no notification.
- **Do sends the title as the user's own message**, once: state and message are saved in one transaction. So the title is always shown whole, has no line breaks or invisible marks, and can't hold what looks like a secret. It is not an approval: what needs one is still asked.
- **Do goes to the Bot that wrote it; "Give to…" to the one you choose** (2026-12-27). A window shows the whole title and every Bot, with who is at work or offline, and only its button starts it: neither Enter on a name nor the second tap of a double one. The rest is as for Do, the project too; the Bot gets the title alone, not who wrote it. If the chosen Bot is gone meanwhile nothing is sent, not even to the main one.
- **A change goes on what the page showed**: it gives the item's version (`updatedAt`, always growing), Undo included, else 409. What is being done can't be put off or dropped, only finished or put back on purpose. So a page left behind can't make it start twice.
- **Always in a new thread**: in the old one the message would close the questions still open there. The new thread joins the project of the old one, if that is still active.
- **In the Bridge, not a page of its own** (ADR 0022): in the map's place where there is room, under the decisions on a phone. Its number counts only what is to do, and equals the rows.
- **Approvals given in advance** (ADR 0025) are listed there too, as their card gets buried in the chat. A Bot's token never gets them, nor the title of the request an item came from.
- A Bot may put off and close; only the user's pages may do, drop and reopen.

## Limits

- The table is new: an older binary ignores it, but doesn't restore a backup made after it.
- A question from before threads (ADR 0020) still closes at any message of the user in that chat, so also at a Do.
- Without `AUTH_PASSWORD` a call with no token counts as the user's, as elsewhere.
- Bots share one system user: a hostile one can write in the database.

## Rejected

- A tab of its own on the phone: five don't fit in 320 px, and it would be a second place for "waits for me".
- Reminders, adding by hand from the page (tell a Bot), a history of every decision (`botctl recall`).
