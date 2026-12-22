-- A new database as the version before projects (d4dc428) makes it, without its rows.
CREATE TABLE bots (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              color TEXT NOT NULL,
              shape TEXT NOT NULL,
              harness TEXT NOT NULL,
              model TEXT,
              session_id TEXT,
              primary_bot INTEGER NOT NULL DEFAULT 0,
              hidden INTEGER NOT NULL DEFAULT 0,
              unread INTEGER NOT NULL DEFAULT 0,
              created_at INTEGER NOT NULL
            , effort TEXT, profile TEXT);
CREATE TABLE messages (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
              role TEXT NOT NULL,
              text TEXT NOT NULL,
              question TEXT,
              error INTEGER NOT NULL DEFAULT 0,
              status TEXT,
              created_at INTEGER NOT NULL
            , from_bot TEXT, reply_to INTEGER, thread_id INTEGER);
CREATE TABLE routines (
              id TEXT PRIMARY KEY,
              bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
              name TEXT NOT NULL,
              cron TEXT NOT NULL,
              instruction TEXT NOT NULL,
              enabled INTEGER NOT NULL DEFAULT 1,
              last_run_at INTEGER,
              created_at INTEGER NOT NULL
            , run_condition TEXT NOT NULL DEFAULT 'always');
CREATE TABLE tasks (
              id INTEGER PRIMARY KEY,
              bot_id TEXT NOT NULL,
              asker_id TEXT NOT NULL,
              origin_id INTEGER,
              status TEXT NOT NULL,
              result TEXT,
              error TEXT,
              created_at INTEGER NOT NULL,
              started_at INTEGER,
              finished_at INTEGER
            , title TEXT, project TEXT, dir TEXT, repo TEXT, lock TEXT, model TEXT, harness TEXT, session_id TEXT, after_id INTEGER, continues INTEGER, priority INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, timeout_min INTEGER, kind TEXT, escalate INTEGER NOT NULL DEFAULT 0, signal TEXT, run_harness TEXT);
CREATE TABLE telegram_in (update_id INTEGER PRIMARY KEY, body TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, message_id INTEGER);
CREATE TABLE telegram_out (id INTEGER PRIMARY KEY AUTOINCREMENT, source INTEGER, part INTEGER NOT NULL, text TEXT NOT NULL,
              markup TEXT, state TEXT NOT NULL DEFAULT 'pending', html INTEGER NOT NULL DEFAULT 0, file TEXT, UNIQUE (source, part));
CREATE TABLE shared_projects (
                name TEXT PRIMARY KEY, revision TEXT NOT NULL, updated INTEGER NOT NULL, project TEXT NOT NULL);
CREATE TABLE workflow_runs (
                client_id TEXT PRIMARY KEY, tasks TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE kv (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE usage (id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id TEXT NOT NULL, task_id INTEGER, harness TEXT NOT NULL,
              model TEXT, input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL, cost_usd REAL, ms INTEGER NOT NULL, created_at INTEGER NOT NULL, msg_id INTEGER, session_id TEXT, session_new INTEGER, attempt INTEGER, effort TEXT, end_reason TEXT, usage_status TEXT, cache_create INTEGER, cost_cum REAL, cost_run REAL, cost_basis TEXT, model_used TEXT, turns INTEGER, ctx_first INTEGER, ctx_last INTEGER, tool_results INTEGER, tool_bytes INTEGER, tools TEXT, compactions INTEGER, system_chars INTEGER, update_chars INTEGER);
CREATE TABLE usage_turn (usage_id INTEGER NOT NULL, n INTEGER NOT NULL, ctx INTEGER NOT NULL, cache_create INTEGER NOT NULL,
              cache_read INTEGER NOT NULL, output INTEGER NOT NULL, tool_bytes INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (usage_id, n));
CREATE TABLE rate_limit (created_at INTEGER NOT NULL, harness TEXT NOT NULL, win TEXT NOT NULL, utilization REAL NOT NULL, resets_at INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE session_prompt (session_id TEXT PRIMARY KEY, hashes TEXT NOT NULL, time_ms INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE client_ids (bot_id TEXT NOT NULL, client_id TEXT NOT NULL,
              message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, PRIMARY KEY (bot_id, client_id));
CREATE TABLE webhooks (id TEXT PRIMARY KEY, routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
              label TEXT NOT NULL DEFAULT '', token_hash TEXT NOT NULL UNIQUE, hint TEXT NOT NULL, secret TEXT,
              created_at INTEGER NOT NULL, last_used_at INTEGER, last_status TEXT);
CREATE TABLE routine_runs (id INTEGER PRIMARY KEY, routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
              webhook_id TEXT, origin TEXT NOT NULL, message_id INTEGER, delivery TEXT, signed INTEGER NOT NULL DEFAULT 0,
              bytes INTEGER NOT NULL DEFAULT 0, content_type TEXT, event TEXT, payload TEXT, at INTEGER NOT NULL);
CREATE TABLE sessions (key TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE push_subs (id INTEGER PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE,
              p256dh TEXT NOT NULL, auth TEXT NOT NULL,
              session_key TEXT REFERENCES sessions(key) ON DELETE CASCADE,
              origin TEXT NOT NULL, created_at INTEGER NOT NULL, last_ok INTEGER, fails INTEGER NOT NULL DEFAULT 0);
CREATE TABLE prompts (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL,
              created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TABLE router_policy (id INTEGER PRIMARY KEY CHECK (id = 1), text TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE route_log (task_id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, harness TEXT NOT NULL,
              level TEXT, model TEXT NOT NULL, effort TEXT, baseline TEXT, source TEXT NOT NULL, rule INTEGER, cap TEXT,
              root INTEGER NOT NULL, step INTEGER NOT NULL DEFAULT 0, ask_up TEXT, created_at INTEGER NOT NULL, policy_ver INTEGER, reason TEXT, caps TEXT, signals TEXT, shadow_level TEXT, shadow_model TEXT, shadow_effort TEXT, shadow_source TEXT, shadow_reason TEXT, cand_level TEXT, ctx_mode TEXT, switched_from TEXT, budget TEXT, escalated INTEGER);
CREATE TABLE route_signal (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, root INTEGER NOT NULL,
              code TEXT NOT NULL, detail TEXT, by TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE router_policy_history (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT, source TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL);
CREATE TABLE router_proposal (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, state TEXT NOT NULL,
              target TEXT NOT NULL, from_value TEXT, to_value TEXT, reason TEXT NOT NULL, stats TEXT NOT NULL, base_ver INTEGER, applied_ver INTEGER, decided_at INTEGER);
CREATE INDEX messages_bot ON messages(bot_id, id);
CREATE INDEX usage_time ON usage(created_at);
CREATE INDEX usage_task ON usage(task_id) WHERE task_id IS NOT NULL;
CREATE INDEX usage_session ON usage(session_id) WHERE session_id IS NOT NULL;
CREATE INDEX usage_turn_time ON usage_turn(created_at);
CREATE INDEX rate_limit_time ON rate_limit(created_at);
CREATE INDEX client_ids_message ON client_ids(message_id);
CREATE INDEX client_ids_time ON client_ids(created_at);
CREATE UNIQUE INDEX routine_runs_delivery ON routine_runs(webhook_id, delivery) WHERE delivery IS NOT NULL;
CREATE INDEX routine_runs_routine ON routine_runs(routine_id, at);
CREATE INDEX routine_runs_message ON routine_runs(message_id);
CREATE UNIQUE INDEX prompts_name ON prompts(bot_id, name COLLATE NOCASE);
CREATE INDEX route_log_root ON route_log(root);
CREATE INDEX route_log_time ON route_log(created_at);
CREATE INDEX route_signal_root ON route_signal(root);
CREATE UNIQUE INDEX one_primary_bot ON bots(primary_bot) WHERE primary_bot = 1;
CREATE INDEX messages_thread ON messages(thread_id, id);
CREATE INDEX telegram_in_message ON telegram_in(message_id) WHERE message_id IS NOT NULL;
CREATE INDEX usage_msg ON usage(msg_id);
CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
              INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
CREATE TRIGGER messages_fts_au AFTER UPDATE OF text ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
              INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text); END;
