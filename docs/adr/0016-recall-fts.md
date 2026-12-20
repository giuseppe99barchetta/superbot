# 0016: Recall is SQLite full-text search in its own derived file, pulled by the Bots

Date: 2026-12-20. Status: accepted.

## Decision

- `botctl recall "<question>"` and `GET /api/recall` search the chats (their existing `messages_fts`), the Bots' memories, `USER.md`, text attachments, finished tasks and the folders in `RECALL_ROOTS`, and return short excerpts with a ref to cite. `recall open <ref>` gives the text around one hit.
- Only FTS5 with BM25, no embeddings: no model or runtime to install, query in milliseconds, explainable hits. For Italian questions: stopwords out, every remaining word required and then any, a light stem (`-zione` → `-zion*`, last vowel off), a small table of synonyms. The index and the chats rank separately and are merged by Reciprocal Rank Fusion.
- Everything but the chats goes into `DATA_DIR/recall.sqlite`, not `app.sqlite`: it is derived, so it stays out of backups and of the restore's schema checks, and can be deleted and rebuilt at any time. An epoch shared with `kv.recall_epoch` (the only write to `app.sqlite`) and a schema number rebuild it when it comes from another database, another version or a restore. One writer thread, readers on their own connections (WAL).
- Pull, not push: a Bot asks when it needs it; one line in its instructions says so. Nothing is added to every prompt.
- Folders only from `.env`: a restored backup or a Bot can't add one. Visibility per Bot is a filter inside the SQL (the user sees all).
- Output for a Bot is fenced like webhook payloads: a nonce per call, said to be data, control characters and the fence marker dropped, 600 characters per excerpt.

## Why

- Bots read whole files (a 17 KB memory is about 5,000 tokens) or grep blindly to find what was decided. Five excerpts are about 800 tokens.
- An earlier test on 127 blocks found embeddings, hybrid and FTS5 at the same recall@5; embeddings need software the server doesn't have.

## Limits

- Without `AUTH_PASSWORD`, `as=<bot>` still gives that Bot's view (spec 24 said team only): with no password the whole API is open anyway.
- Per-Bot visibility is not a security boundary: Bots share a token and a system user (real fix: a token per Bot and botd on its own user).
- Synonyms not in the table are missed; secret detection drops a chunk on patterns, so unusual secrets can get in and harmless text can be dropped.
- Prompt injection from indexed text is lowered by the fence, not removed.
- Embeddings would be considered only if recall@5 on real questions stays under 70% and an embeddings host is configured on purpose.
