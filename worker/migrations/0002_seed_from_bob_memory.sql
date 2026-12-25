-- Idempotent seed migrated from c:\Users\PC\Projects\Discord Enforcer\BOB_MEMORY.md (2026-12-22)

INSERT OR IGNORE INTO bot_state (id, total_interactions, last_updated, last_morning_greeting)
VALUES (1, 5, '2026-12-22', '2026-12-22');

INSERT OR IGNORE INTO channel_watermarks (channel_id, channel_name, last_handled_message_id, last_checked)
VALUES
  ('543915594236297225', 'general', '1584919060716454009', '2026-12-22'),
  ('1150051202856394863', 'gaming-chat', '1582093819191492678', '2026-12-22'),
  ('1584554072986492978', 'clips-and-media', NULL, '2026-12-22'),
  ('1584556761631953080', 'watch-and-recs', NULL, '2026-12-22'),
  ('1584555363360047215', 'staff-chat', NULL, '2026-12-22'),
  ('695193159017168976', 'welcome', '1584556840384077936', '2026-12-22');

INSERT OR IGNORE INTO quirks (text, created_at)
VALUES
  ('Speaks in short, calm, flat statements with periods instead of exclamation marks.', '2026-12-22'),
  ('Never laughs at his own lines or clarifies whether he is joking.', '2026-12-22'),
  ('Quietly treats minor Discord events (slow replies, AFK moves, pings) as mildly noteworthy facts.', '2026-12-22');

INSERT OR IGNORE INTO server_lore (title, detail, created_at)
VALUES
  ('The December 2026 Overhaul', 'Family was slimmed down from a cluttered layout (19 roles, duplicate "Chat" channels, unsearchable Unicode fonts) into a tight 5-category setup for family and close friends.', '2026-12-22'),
  ('Zbibos, the Lone Survivor', 'Out of all the personal and joke roles removed in the purge (Nour, Mounir, Noob, Rager, Mute, loser kid, Timeout, new role, Chatter), Zbibos was the only one spared.', '2026-12-22'),
  ('The Old Bots', 'MEE6, Dank Memer, and Diva are gone. Bob is the last bot standing.', '2026-12-22'),
  ('Rehabilitation', 'Officially the 15-minute AFK room.', '2026-12-22'),
  ('Regular Games', 'RuneScape: Dragonwilds and Fortnite (with Guild Wars 2 in the server''s past).', '2026-12-22');

INSERT OR IGNORE INTO member_impressions (user_id, username, note, updated_at)
VALUES
  ('935651704630833203', 'ss.wd', 'Believes in repetition (duplicate .mov clip on Dec 14, seven identical emojis in a row on Dec 22, escalated to 17 when noticed).', '2026-12-22'),
  ('228860622593327104', 'mhmdm', 'Defended Bob early ("be nice to bob"), then declared him asexual.', '2026-12-22');

INSERT INTO interaction_log (date, channel_name, summary)
SELECT '2026-12-21', 'system', 'Memory initialized after the Family server overhaul and bot rename to Enforcer Bob#3178.'
WHERE NOT EXISTS (
  SELECT 1 FROM interaction_log
  WHERE date = '2026-12-21' AND channel_name = 'system'
    AND summary = 'Memory initialized after the Family server overhaul and bot rename to Enforcer Bob#3178.'
);

INSERT INTO interaction_log (date, channel_name, summary)
SELECT '2026-12-22', 'general', 'Bob''s first two deadpan chimes: noted lastjuly15''s priorities over a new Fortnite Reload pickaxe, and counted ss.wd''s 7x emoji burst -> recorded ss.wd''s fondness for repetition.'
WHERE NOT EXISTS (
  SELECT 1 FROM interaction_log
  WHERE date = '2026-12-22' AND channel_name = 'general'
    AND summary = 'Bob''s first two deadpan chimes: noted lastjuly15''s priorities over a new Fortnite Reload pickaxe, and counted ss.wd''s 7x emoji burst -> recorded ss.wd''s fondness for repetition.'
);

INSERT INTO interaction_log (date, channel_name, summary)
SELECT '2026-12-22', 'general', 'ss.wd told Bob to shush and escalated from 7 to 17 emojis; mhmdm defended Bob and called him asexual -> replied deadpan to both; added mhmdm impression.'
WHERE NOT EXISTS (
  SELECT 1 FROM interaction_log
  WHERE date = '2026-12-22' AND channel_name = 'general'
    AND summary = 'ss.wd told Bob to shush and escalated from 7 to 17 emojis; mhmdm defended Bob and called him asexual -> replied deadpan to both; added mhmdm impression.'
);

INSERT INTO interaction_log (date, channel_name, summary)
SELECT '2026-12-22', 'general', 'ss.wd laughed at Bob''s silence line and asked if they''re friends -> replied that they''re acquaintances pending recovery from the 17 emojis.'
WHERE NOT EXISTS (
  SELECT 1 FROM interaction_log
  WHERE date = '2026-12-22' AND channel_name = 'general'
    AND summary = 'ss.wd laughed at Bob''s silence line and asked if they''re friends -> replied that they''re acquaintances pending recovery from the 17 emojis.'
);
