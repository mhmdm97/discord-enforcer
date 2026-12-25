import type {
  BobMemory,
  ChannelWatermark,
  D1DatabaseLike,
  InteractionLogEntry,
  MemoryAddition,
  TakeoverState,
} from "./types.ts";

interface BotStateRow {
  total_interactions: number;
  last_updated: string;
  last_morning_greeting: string;
  paused?: number;
  paused_by?: string | null;
  paused_until?: string | null;
}

interface TakeoverRow {
  paused: number;
  paused_by: string | null;
  paused_until: string | null;
}

interface WatermarkRow {
  channel_id: string;
  channel_name: string;
  last_handled_message_id: string | null;
  last_checked: string;
}

interface QuirkRow {
  text: string;
}

interface LoreRow {
  title: string;
  detail: string;
}

interface ImpressionRow {
  user_id: string;
  username: string;
  note: string;
  updated_at: string;
}

interface LogRow {
  date: string;
  channel_name: string;
  summary: string;
}

export async function loadMemory(db: D1DatabaseLike): Promise<BobMemory> {
  const [state, watermarksRes, quirksRes, loreRes, impressionsRes, logRes] =
    await Promise.all([
      db
        .prepare(
          "SELECT total_interactions, last_updated, last_morning_greeting, paused, paused_by, paused_until FROM bot_state WHERE id = 1",
        )
        .first<BotStateRow>(),
      db
        .prepare(
          "SELECT channel_id, channel_name, last_handled_message_id, last_checked FROM channel_watermarks",
        )
        .all<WatermarkRow>(),
      db.prepare("SELECT text FROM quirks ORDER BY id ASC").all<QuirkRow>(),
      db
        .prepare("SELECT title, detail FROM server_lore ORDER BY id ASC")
        .all<LoreRow>(),
      db
        .prepare(
          "SELECT user_id, username, note, updated_at FROM member_impressions ORDER BY updated_at ASC",
        )
        .all<ImpressionRow>(),
      db
        .prepare(
          "SELECT date, channel_name, summary FROM interaction_log ORDER BY id DESC LIMIT 15",
        )
        .all<LogRow>(),
    ]);

  const watermarks: Record<string, ChannelWatermark> = {};
  for (const row of watermarksRes.results) {
    watermarks[row.channel_id] = {
      channelId: row.channel_id,
      channelName: row.channel_name,
      lastHandledMessageId: row.last_handled_message_id,
      lastChecked: row.last_checked,
    };
  }

  return {
    totalInteractions: state?.total_interactions ?? 0,
    lastUpdated: state?.last_updated ?? "1970-01-01",
    lastMorningGreeting: state?.last_morning_greeting ?? "1970-01-01",
    takeover: {
      paused: Boolean(state?.paused),
      pausedBy: state?.paused_by ?? null,
      pausedUntil: state?.paused_until ?? null,
    },
    watermarks,
    quirks: quirksRes.results.map((r) => r.text),
    lore: loreRes.results.map((r) => ({ title: r.title, detail: r.detail })),
    impressions: impressionsRes.results.map((r) => ({
      userId: r.user_id,
      username: r.username,
      note: r.note,
      updatedAt: r.updated_at,
    })),
    // Reverse DESC slice so prompts receive entries oldest -> newest.
    recentLog: [...logRes.results].reverse().map((r) => ({
      date: r.date,
      channelName: r.channel_name,
      summary: r.summary,
    })),
  };
}

export async function getTakeoverState(
  db: D1DatabaseLike,
): Promise<TakeoverState> {
  const row = await db
    .prepare(
      "SELECT paused, paused_by, paused_until FROM bot_state WHERE id = 1",
    )
    .first<TakeoverRow>();

  return {
    paused: Boolean(row?.paused),
    pausedBy: row?.paused_by ?? null,
    pausedUntil: row?.paused_until ?? null,
  };
}

export async function setTakeoverState(
  db: D1DatabaseLike,
  input: {
    paused: boolean;
    pausedBy?: string | null;
    pausedUntil?: string | null;
  },
): Promise<TakeoverState> {
  const pausedInt = input.paused ? 1 : 0;
  const pausedBy = input.paused ? (input.pausedBy ?? null) : null;
  const pausedUntil = input.paused ? (input.pausedUntil ?? null) : null;

  await db
    .prepare(
      "UPDATE bot_state SET paused = ?1, paused_by = ?2, paused_until = ?3 WHERE id = 1",
    )
    .bind(pausedInt, pausedBy, pausedUntil)
    .run();

  return {
    paused: Boolean(pausedInt),
    pausedBy,
    pausedUntil,
  };
}

export async function clearTakeoverState(db: D1DatabaseLike): Promise<void> {
  await setTakeoverState(db, {
    paused: false,
    pausedBy: null,
    pausedUntil: null,
  });
}

export interface WatermarkUpdate {
  channelId: string;
  channelName: string;
  lastHandledMessageId: string | null;
}

export async function advanceChannelWatermarks(
  db: D1DatabaseLike,
  updates: readonly WatermarkUpdate[],
  checkedDate: string,
): Promise<void> {
  for (const update of updates) {
    await db
      .prepare(
        `INSERT INTO channel_watermarks (channel_id, channel_name, last_handled_message_id, last_checked)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(channel_id) DO UPDATE SET
           channel_name = excluded.channel_name,
           last_handled_message_id = excluded.last_handled_message_id,
           last_checked = excluded.last_checked`,
      )
      .bind(
        update.channelId,
        update.channelName,
        update.lastHandledMessageId,
        checkedDate,
      )
      .run();
  }
}

export interface RecordRunInput {
  interactionsDelta: number;
  updatedDate: string;
  morningGreetingDate?: string;
  memoryUpdate?: MemoryAddition | null;
  logEntries: readonly InteractionLogEntry[];
}

export async function recordSuccessfulRun(
  db: D1DatabaseLike,
  input: RecordRunInput,
): Promise<void> {
  const stateChanged =
    input.interactionsDelta > 0 || input.morningGreetingDate !== undefined;

  if (stateChanged) {
    await db
      .prepare(
        `INSERT INTO bot_state (id, total_interactions, last_updated, last_morning_greeting)
         VALUES (1, ?1, ?2, COALESCE(?3, '1970-01-01'))
         ON CONFLICT(id) DO UPDATE SET
           total_interactions = bot_state.total_interactions + excluded.total_interactions,
           last_updated = ?2,
           last_morning_greeting = COALESCE(?3, bot_state.last_morning_greeting)`,
      )
      .bind(
        input.interactionsDelta,
        input.updatedDate,
        input.morningGreetingDate ?? null,
      )
      .run();
  }

  if (input.memoryUpdate) {
    const mu = input.memoryUpdate;
    if (mu.type === "quirk" && mu.value.trim()) {
      await db
        .prepare(
          "INSERT OR IGNORE INTO quirks (text, created_at) VALUES (?1, ?2)",
        )
        .bind(mu.value.trim(), input.updatedDate)
        .run();
    } else if (mu.type === "lore" && mu.key.trim() && mu.value.trim()) {
      await db
        .prepare(
          "INSERT OR IGNORE INTO server_lore (title, detail, created_at) VALUES (?1, ?2, ?3)",
        )
        .bind(mu.key.trim(), mu.value.trim(), input.updatedDate)
        .run();
    } else if (mu.type === "impression" && mu.key.trim() && mu.value.trim()) {
      const username = mu.username?.trim() || mu.key.trim();
      await db
        .prepare(
          `INSERT INTO member_impressions (user_id, username, note, updated_at)
           VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(user_id) DO UPDATE SET
             username = excluded.username,
             note = excluded.note,
             updated_at = excluded.updated_at`,
        )
        .bind(mu.key.trim(), username, mu.value.trim(), input.updatedDate)
        .run();
    }
  }

  for (const entry of input.logEntries) {
    await db
      .prepare(
        "INSERT INTO interaction_log (date, channel_name, summary) VALUES (?1, ?2, ?3)",
      )
      .bind(entry.date, entry.channelName, entry.summary)
      .run();
  }
}
