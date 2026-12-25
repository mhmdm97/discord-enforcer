-- Add remote takeover / hijack control columns to the bot_state singleton row.
ALTER TABLE bot_state ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_state ADD COLUMN paused_by TEXT;
ALTER TABLE bot_state ADD COLUMN paused_until TEXT;
