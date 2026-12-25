CREATE TABLE IF NOT EXISTS bot_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_interactions INTEGER NOT NULL DEFAULT 0,
  last_updated TEXT NOT NULL,
  last_morning_greeting TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_watermarks (
  channel_id TEXT PRIMARY KEY,
  channel_name TEXT NOT NULL,
  last_handled_message_id TEXT,
  last_checked TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quirks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS server_lore (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL UNIQUE,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS member_impressions (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  note TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS interaction_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
