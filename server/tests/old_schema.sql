-- The database as it was before tasks: one finished chat, one task running, one queued.
CREATE TABLE IF NOT EXISTS bots (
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
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  question TEXT,
  error INTEGER NOT NULL DEFAULT 0,
  status TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_bot ON messages(bot_id, id);
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  cron TEXT NOT NULL,
  instruction TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL
);
ALTER TABLE messages ADD COLUMN from_bot TEXT;
ALTER TABLE bots ADD COLUMN effort TEXT;
INSERT INTO bots (id, name, color, shape, harness, primary_bot, created_at) VALUES
  ('aaaa', 'Ann', '#f5f5f5', 'drop', 'claude', 1, 1), ('bbbb', 'Ben', '#f5f5f5', 'drop', 'claude', 0, 2);
INSERT INTO messages (id, bot_id, role, text, status, from_bot, created_at) VALUES
  (1, 'aaaa', 'user', 'old chat', 'done', NULL, 1),
  (2, 'bbbb', 'peer', 'was running', 'running', 'aaaa', 2),
  (3, 'bbbb', 'peer', 'was queued', 'queued', 'aaaa', 3);
