import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleAdminRequest } from "../src/admin.ts";
import { runCheckIn } from "../src/checkin.ts";
import {
  ACTIVE_CHANNELS,
  BOT_ROLE_ID,
  BOT_USER_ID,
  GENERAL_CHANNEL_ID,
} from "../src/constants.ts";
import { extractUnhandledBursts, isDirectedAtBob } from "../src/filter.ts";
import { sanitizeReply } from "../src/persona.ts";
import {
  getBeirutNow,
  isActiveCheckInHour,
  shouldSendMorningGreeting,
} from "../src/time.ts";
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1ResultLike,
  DiscordMessage,
} from "../src/types.ts";

class InMemoryD1 implements D1DatabaseLike {
  botState = {
    id: 1,
    total_interactions: 5,
    last_updated: "2026-12-22",
    last_morning_greeting: "2026-12-22",
    paused: 0,
    paused_by: null as string | null,
    paused_until: null as string | null,
  };
  watermarks = new Map<
    string,
    {
      channel_id: string;
      channel_name: string;
      last_handled_message_id: string | null;
      last_checked: string;
    }
  >();
  quirks = new Set<string>([
    "Speaks in short, calm, flat statements with periods instead of exclamation marks.",
  ]);
  lore = new Map<string, string>([
    ["Rehabilitation", "Officially the 15-minute AFK room."],
  ]);
  impressions = new Map<
    string,
    { user_id: string; username: string; note: string; updated_at: string }
  >();
  logs: Array<{ date: string; channel_name: string; summary: string }> = [];

  constructor() {
    this.watermarks.set("543915594236297225", {
      channel_id: "543915594236297225",
      channel_name: "general",
      last_handled_message_id: "1584919060716454009",
      last_checked: "2026-12-22",
    });
    this.watermarks.set("1150051202856394863", {
      channel_id: "1150051202856394863",
      channel_name: "gaming-chat",
      last_handled_message_id: "1582093819191492678",
      last_checked: "2026-12-22",
    });
    this.watermarks.set("695193159017168976", {
      channel_id: "695193159017168976",
      channel_name: "welcome",
      last_handled_message_id: "1584556840384077936",
      last_checked: "2026-12-22",
    });
  }

  prepare(query: string): D1PreparedStatementLike {
    const db = this;
    const normalized = query.replace(/\s+/g, " ").trim();
    let params: unknown[] = [];

    const stmt: D1PreparedStatementLike = {
      bind(...values: unknown[]) {
        params = values;
        return stmt;
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        const res = await stmt.all<T>();
        return res.results[0] ?? null;
      },
      async all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>> {
        if (normalized.includes("FROM bot_state")) {
          return {
            results: [{ ...db.botState } as unknown as T],
            success: true,
          };
        }
        if (normalized.includes("FROM channel_watermarks")) {
          return {
            results: Array.from(db.watermarks.values()) as unknown as T[],
            success: true,
          };
        }
        if (normalized.includes("FROM quirks")) {
          return {
            results: Array.from(db.quirks).map(
              (text) => ({ text }) as unknown as T,
            ),
            success: true,
          };
        }
        if (normalized.includes("FROM server_lore")) {
          return {
            results: Array.from(db.lore.entries()).map(
              ([title, detail]) => ({ title, detail }) as unknown as T,
            ),
            success: true,
          };
        }
        if (normalized.includes("FROM member_impressions")) {
          return {
            results: Array.from(db.impressions.values()) as unknown as T[],
            success: true,
          };
        }
        if (normalized.includes("FROM interaction_log")) {
          return {
            results: [...db.logs].reverse().slice(0, 15) as unknown as T[],
            success: true,
          };
        }
        throw new Error(`Unhandled SELECT query in test stub: ${normalized}`);
      },
      async run(): Promise<D1ResultLike<unknown>> {
        if (normalized.startsWith("INSERT INTO channel_watermarks")) {
          const [channel_id, channel_name, last_handled_message_id, last_checked] =
            params as [string, string, string | null, string];
          db.watermarks.set(channel_id, {
            channel_id,
            channel_name,
            last_handled_message_id,
            last_checked,
          });
          return { results: [], success: true };
        }
        if (normalized.startsWith("INSERT INTO bot_state")) {
          const [delta, updatedDate, morningGreetingDate] = params as [
            number,
            string,
            string | null,
          ];
          db.botState.total_interactions += delta;
          db.botState.last_updated = updatedDate;
          if (morningGreetingDate !== null) {
            db.botState.last_morning_greeting = morningGreetingDate;
          }
          return { results: [], success: true };
        }
        if (normalized.startsWith("INSERT OR IGNORE INTO quirks")) {
          const [text] = params as [string];
          db.quirks.add(text);
          return { results: [], success: true };
        }
        if (normalized.startsWith("INSERT OR IGNORE INTO server_lore")) {
          const [title, detail] = params as [string, string];
          if (!db.lore.has(title)) {
            db.lore.set(title, detail);
          }
          return { results: [], success: true };
        }
        if (normalized.startsWith("INSERT INTO member_impressions")) {
          const [user_id, username, note, updated_at] = params as [
            string,
            string,
            string,
            string,
          ];
          db.impressions.set(user_id, { user_id, username, note, updated_at });
          return { results: [], success: true };
        }
        if (normalized.startsWith("UPDATE bot_state SET paused =")) {
          const [paused, pausedBy, pausedUntil] = params as [
            number,
            string | null,
            string | null,
          ];
          db.botState.paused = paused;
          db.botState.paused_by = pausedBy;
          db.botState.paused_until = pausedUntil;
          return { results: [], success: true };
        }
        if (normalized.startsWith("INSERT INTO interaction_log")) {
          const [date, channel_name, summary] = params as [
            string,
            string,
            string,
          ];
          db.logs.push({ date, channel_name, summary });
          return { results: [], success: true };
        }
        throw new Error(`Unhandled write query in test stub: ${normalized}`);
      },
    };
    return stmt;
  }
}

function makeMsg(
  id: string,
  authorId: string,
  username: string,
  content: string,
  extra: Partial<DiscordMessage> = {},
): DiscordMessage {
  return {
    id,
    author: { id: authorId, username, bot: authorId === BOT_USER_ID },
    content,
    timestamp: "2026-12-22T13:18:00.000Z",
    ...extra,
  };
}

describe("time helpers (Asia/Beirut)", () => {
  it("converts winter UTC+2 and summer DST UTC+3 accurately", () => {
    const winter = getBeirutNow(new Date("2026-12-22T13:15:00.000Z"));
    assert.deepEqual(winter, { date: "2026-12-22", hour: 15, minute: 15 });

    const summer = getBeirutNow(new Date("2026-07-15T06:00:00.000Z"));
    assert.deepEqual(summer, { date: "2026-07-15", hour: 9, minute: 0 });

    const midnight = getBeirutNow(new Date("2026-12-22T22:00:00.000Z"));
    assert.deepEqual(midnight, { date: "2026-12-23", hour: 0, minute: 0 });
  });

  it("enforces active check-in hours (09:00-00:00)", () => {
    assert.equal(isActiveCheckInHour(0), true);
    for (let h = 1; h <= 8; h++) {
      assert.equal(isActiveCheckInHour(h), false, `hour ${h} should be skipped`);
    }
    for (let h = 9; h <= 23; h++) {
      assert.equal(isActiveCheckInHour(h), true, `hour ${h} should be active`);
    }
  });

  it("enforces morning greeting window and daily deduplication", () => {
    assert.equal(shouldSendMorningGreeting("2026-12-22", 9, "2026-12-22"), false);
    assert.equal(shouldSendMorningGreeting("2026-12-23", 9, "2026-12-22"), true);
    assert.equal(shouldSendMorningGreeting("2026-12-23", 12, "2026-12-22"), true);
    assert.equal(shouldSendMorningGreeting("2026-12-23", 13, "2026-12-22"), false);
    assert.equal(shouldSendMorningGreeting("2026-12-23", 0, "2026-12-22"), false);
  });
});

describe("message filtering and burst grouping", () => {
  it("matches valid triggers and ignores Bob's own messages and admin pings", () => {
    const bobMsg = makeMsg("100", BOT_USER_ID, "Enforcer Bob", "Still here.");
    const map = new Map<string, DiscordMessage>([[bobMsg.id, bobMsg]]);

    assert.equal(isDirectedAtBob(bobMsg, map), false);
    assert.equal(
      isDirectedAtBob(
        makeMsg("101", "111", "mhmdm", "<@&610901937612783711> test"),
        map,
      ),
      false,
    );
    assert.equal(
      isDirectedAtBob(
        makeMsg("102", "111", "user", "having a kabob tonight"),
        map,
      ),
      false,
    );
    assert.equal(
      isDirectedAtBob(
        {
          id: "102b",
          author: { id: "999", username: "otherbot", bot: true },
          content: `<@${BOT_USER_ID}> hey bob`,
          timestamp: "2026-12-22T12:00:00.000Z",
        },
        map,
      ),
      false,
    );
    assert.equal(
      isDirectedAtBob(
        makeMsg("103", "111", "user", `<@${BOT_USER_ID}> hi`),
        map,
      ),
      true,
    );
    assert.equal(
      isDirectedAtBob(
        makeMsg("104", "111", "user", `<@!${BOT_USER_ID}> hi`),
        map,
      ),
      true,
    );
    assert.equal(
      isDirectedAtBob(
        makeMsg("105", "111", "user", `<@&${BOT_ROLE_ID}> ping`),
        map,
      ),
      true,
    );
    assert.equal(
      isDirectedAtBob(
        makeMsg("106", "111", "user", "hey enforcer bob"),
        map,
      ),
      true,
    );
    assert.equal(
      isDirectedAtBob(
        makeMsg("107", "111", "user", "fair point", {
          message_reference: { message_id: "100" },
        }),
        map,
      ),
      true,
    );
    assert.equal(
      isDirectedAtBob(
        makeMsg("108", "111", "user", "fair point", {
          referenced_message: bobMsg,
        }),
        map,
      ),
      true,
    );
  });

  it("ignores messages <= watermark and groups same-author bursts", () => {
    const msgs: DiscordMessage[] = [
      makeMsg("1584919060716454009", "222", "old", "hey bob"),
      makeMsg("1584922976883581043", "484809537434419221", "itsadamz", `<@${BOT_USER_ID}> can we become besties/`),
      makeMsg("1584923171247620107", "453237249354760203", "not_naz", "Hey bob"),
      makeMsg("1584923207943852194", "484809537434419221", "itsadamz", `if anyone tags me can you reply <@${BOT_USER_ID}>`),
      makeMsg("1584923292995817629", "228860622593327104", "mhmdm", "<@&610901937612783711> test"),
    ];

    const res = extractUnhandledBursts(
      GENERAL_CHANNEL_ID,
      "general",
      msgs,
      "1584919060716454009",
    );

    assert.equal(res.newestMessageId, "1584923292995817629");
    assert.equal(res.bursts.length, 2);

    const adamBurst = res.bursts.find((b) => b.authorUsername === "itsadamz");
    assert.ok(adamBurst);
    assert.equal(adamBurst.messages.length, 2);
    assert.equal(adamBurst.replyToMessageId, "1584923207943852194");

    const nazBurst = res.bursts.find((b) => b.authorUsername === "not_naz");
    assert.ok(nazBurst);
    assert.equal(nazBurst.messages.length, 1);
    assert.equal(nazBurst.replyToMessageId, "1584923171247620107");
  });

  it("neutralizes accidental @everyone and @here pings", () => {
    const out = sanitizeReply("  Hey @everyone and @HERE.  ");
    assert.equal(out.includes("@everyone"), false);
    assert.equal(out.includes("@HERE"), false);
    assert.equal(out, "Hey @\u200beveryone and @\u200bhere.");
  });
});

describe("runCheckIn end-to-end", () => {
  it("handles unhandled bursts, sends safe replies, updates D1 state & watermark", async () => {
    const db = new InMemoryD1();
    const postedBodies: Array<Record<string, unknown>> = [];
    let geminiHeaders: Record<string, string> = {};
    let geminiUrl = "";

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.includes("discord.com/api/v10/channels/") && method === "GET") {
        if (url.includes(GENERAL_CHANNEL_ID)) {
          return Response.json([
            makeMsg("1584923292995817629", "228860622593327104", "mhmdm", "<@&610901937612783711> test"),
            makeMsg("1584923207943852194", "484809537434419221", "itsadamz", `reply on my behalf <@${BOT_USER_ID}>`),
            makeMsg("1584923171247620107", "453237249354760203", "not_naz", "Hey bob"),
            makeMsg("1584922976883581043", "484809537434419221", "itsadamz", `<@${BOT_USER_ID}> can we become besties/`),
            makeMsg("1584919060716454009", "228860622593327104", "mhmdm", "<@484809537434419221> fout discord"),
          ]);
        }
        return Response.json([]);
      }

      if (url.includes("discord.com/api/v10/channels/") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        postedBodies.push(body);
        return Response.json({
          id: `90000000000000000${postedBodies.length}`,
          channel_id: GENERAL_CHANNEL_ID,
          content: String(body.content),
        });
      }

      if (url.includes("generativelanguage.googleapis.com")) {
        geminiUrl = url;
        geminiHeaders = Object.fromEntries(new Headers(init?.headers).entries());
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      replies: [
                        {
                          channelId: GENERAL_CHANNEL_ID,
                          replyToMessageId: "1584923171247620107",
                          action: "reply",
                          content: "Afternoon. Everything's where you left it.",
                        },
                        {
                          channelId: GENERAL_CHANNEL_ID,
                          replyToMessageId: "1584923207943852194",
                          action: "reply",
                          content:
                            "A bit early for besties. Reception isn't in my job description.",
                        },
                        // Bogus target invented by model should be ignored.
                        {
                          channelId: GENERAL_CHANNEL_ID,
                          replyToMessageId: "12345",
                          action: "reply",
                          content: "Should never be sent.",
                        },
                      ],
                      memoryUpdate: {
                        type: "impression",
                        key: "484809537434419221",
                        username: "itsadamz",
                        value:
                          "Asked to be besties and immediately tried to delegate reception duties.",
                      },
                      logSummary:
                        "Greeted not_naz and declined itsadamz's bestie/receptionist pitch.",
                    }),
                  },
                ],
              },
            },
          ],
        });
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const result = await runCheckIn(
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
        GEMINI_MODEL: "gemini-helium",
      },
      {
        now: new Date("2026-12-22T13:30:00.000Z"), // 15:30 Asia/Beirut
        fetchImpl: mockFetch,
      },
    );

    assert.equal(result.skipped, false);
    assert.equal(result.scannedChannels, ACTIVE_CHANNELS.length);
    assert.equal(result.failedChannels.length, 0);
    assert.equal(result.burstsFound, 2);
    assert.equal(result.repliesSent.length, 2);
    assert.equal(result.morningGreetingSent, null);
    assert.equal(result.totalInteractionsAfter, 7);
    assert.equal(result.stageAfter, 1);
    assert.equal(result.memoryUpdated, true);

    assert.equal(geminiUrl.includes("test-gemini-key"), false);
    assert.equal(geminiHeaders["x-goog-api-key"], "test-gemini-key");

    for (const body of postedBodies) {
      assert.deepEqual(body.allowed_mentions, {
        parse: [],
        replied_user: true,
      });
    }

    assert.equal(
      db.watermarks.get(GENERAL_CHANNEL_ID)?.last_handled_message_id,
      "1584923292995817629",
    );
    assert.equal(db.botState.total_interactions, 7);
    assert.ok(db.impressions.has("484809537434419221"));
    assert.equal(db.logs.length, 1);
  });

  it("does not advance watermark or interaction count when Gemini returns 500", async () => {
    const db = new InMemoryD1();

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("discord.com/api/v10/channels/")) {
        if (url.includes(GENERAL_CHANNEL_ID)) {
          return Response.json([
            makeMsg("1584923171247620107", "453237249354760203", "not_naz", "Hey bob"),
          ]);
        }
        return Response.json([]);
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return new Response("Internal Error", { status: 500 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const result = await runCheckIn(
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
      },
      {
        now: new Date("2026-12-22T13:30:00.000Z"),
        fetchImpl: mockFetch,
      },
    );

    assert.equal(result.repliesSent.length, 0);
    assert.equal(result.totalInteractionsAfter, 5);
    assert.equal(db.botState.total_interactions, 5);
    assert.equal(
      db.watermarks.get(GENERAL_CHANNEL_ID)?.last_handled_message_id,
      "1584919060716454009",
    );
    assert.equal(db.logs.length, 0);
  });

  it("sends one morning greeting on a new Beirut morning without incrementing interactions", async () => {
    const db = new InMemoryD1();
    const sentMessages: Array<{ url: string; content: string }> = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.includes("discord.com/api/v10/channels/") && method === "GET") {
        return Response.json([]);
      }
      if (url.includes("discord.com/api/v10/channels/") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { content: string };
        sentMessages.push({ url, content: body.content });
        return Response.json({
          id: "999000000000000001",
          channel_id: GENERAL_CHANNEL_ID,
          content: body.content,
        });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      content:
                        "Morning. Rehabilitation is empty so far, which is a promising start.",
                      logSummary: "Sent daily morning greeting in #general.",
                    }),
                  },
                ],
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const result = await runCheckIn(
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
      },
      {
        now: new Date("2026-12-23T07:00:00.000Z"), // 09:00 Asia/Beirut next day
        fetchImpl: mockFetch,
      },
    );

    assert.equal(result.skipped, false);
    assert.ok(result.morningGreetingSent);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].url.includes(GENERAL_CHANNEL_ID), true);
    assert.equal(db.botState.last_morning_greeting, "2026-12-23");
    assert.equal(db.botState.total_interactions, 5);
    assert.equal(result.totalInteractionsAfter, 5);
    assert.equal(db.logs.length, 1);
  });

  it("skips Discord and Gemini calls during Beirut quiet hours (01:00-08:59)", async () => {
    const db = new InMemoryD1();
    let fetchCalls = 0;

    const mockFetch = (async () => {
      fetchCalls += 1;
      throw new Error("Should not call fetch during quiet hours");
    }) as typeof fetch;

    const result = await runCheckIn(
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
      },
      {
        now: new Date("2026-12-22T01:00:00.000Z"), // 03:00 Asia/Beirut
        fetchImpl: mockFetch,
      },
    );

    assert.equal(result.skipped, true);
    assert.equal(result.reason, "outside_active_hours");
    assert.equal(fetchCalls, 0);
  });

  it("advances watermark without replying or bumping interactions when Bob chooses to ignore", async () => {
    const db = new InMemoryD1();
    let discordPostCalls = 0;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.includes("discord.com/api/v10/channels/") && method === "GET") {
        if (url.includes(GENERAL_CHANNEL_ID)) {
          return Response.json([
            makeMsg("1584929999999999999", "935651704630833203", "ss.wd", "bob spam spam bob"),
          ]);
        }
        return Response.json([]);
      }
      if (url.includes("discord.com/api/v10/channels/") && method === "POST") {
        discordPostCalls += 1;
        throw new Error("Should not send a Discord message when action is ignore");
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      replies: [
                        {
                          channelId: GENERAL_CHANNEL_ID,
                          replyToMessageId: "1584929999999999999",
                          action: "ignore",
                          content: "",
                        },
                      ],
                      memoryUpdate: null,
                      logSummary: "Left spam burst on read.",
                    }),
                  },
                ],
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const result = await runCheckIn(
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
      },
      {
        now: new Date("2026-12-22T13:30:00.000Z"),
        fetchImpl: mockFetch,
      },
    );

    assert.equal(discordPostCalls, 0);
    assert.equal(result.burstsFound, 1);
    assert.equal(result.ignoredBursts, 1);
    assert.equal(result.repliesSent.length, 0);
    assert.equal(result.totalInteractionsAfter, 5);
    assert.equal(db.botState.total_interactions, 5);
    assert.equal(
      db.watermarks.get(GENERAL_CHANNEL_ID)?.last_handled_message_id,
      "1584929999999999999",
    );
  });
});

describe("takeover guard and /admin/* endpoints", () => {
  it("skips runCheckIn with 0 fetch calls while hijacked", async () => {
    const db = new InMemoryD1();
    db.botState.paused = 1;
    db.botState.paused_by = "antigravity-local";
    db.botState.paused_until = null;

    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls += 1;
      throw new Error("Should not call fetch while hijacked");
    }) as typeof fetch;

    const result = await runCheckIn(
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
      },
      {
        now: new Date("2026-12-22T13:30:00.000Z"),
        fetchImpl: mockFetch,
      },
    );

    assert.equal(result.skipped, true);
    assert.equal(result.reason, "hijacked_by_local");
    assert.equal(fetchCalls, 0);
    assert.equal(db.botState.paused, 1);
  });

  it("auto-clears expired takeover lease and resumes runCheckIn", async () => {
    const db = new InMemoryD1();
    db.botState.paused = 1;
    db.botState.paused_by = "antigravity-local";
    db.botState.paused_until = "2026-12-22T13:00:00.000Z";

    const mockFetch = (async () => Response.json([])) as typeof fetch;

    const result = await runCheckIn(
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
      },
      {
        now: new Date("2026-12-22T13:30:00.000Z"),
        fetchImpl: mockFetch,
      },
    );

    assert.equal(result.skipped, false);
    assert.equal(db.botState.paused, 0);
    assert.equal(db.botState.paused_by, null);
    assert.equal(db.botState.paused_until, null);
  });

  it("returns 503 when ADMIN_TOKEN is unset and 401 for missing or wrong Bearer token", async () => {
    const db = new InMemoryD1();

    const unsetRes = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/status"),
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
      },
    );
    assert.equal(unsetRes.status, 503);

    const missingRes = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/status"),
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
        ADMIN_TOKEN: "secret-123",
      },
    );
    assert.equal(missingRes.status, 401);

    const wrongRes = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/status", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
        ADMIN_TOKEN: "secret-123",
      },
    );
    assert.equal(wrongRes.status, 401);
  });

  it("toggles takeover and release with optional watermark sync", async () => {
    const db = new InMemoryD1();
    const env = {
      DB: db,
      DISCORD_BOT_TOKEN: "test-discord-token",
      GEMINI_API_KEY: "test-gemini-key",
      ADMIN_TOKEN: "secret-123",
    };

    const takeoverRes = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/takeover", {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ pausedBy: "local-test", durationMinutes: 30 }),
      }),
      env,
    );
    assert.equal(takeoverRes.status, 200);
    const takeoverJson = (await takeoverRes.json()) as {
      ok: boolean;
      takeover: { paused: boolean; pausedBy: string | null; pausedUntil: string | null };
    };
    assert.equal(takeoverJson.ok, true);
    assert.equal(takeoverJson.takeover.paused, true);
    assert.equal(takeoverJson.takeover.pausedBy, "local-test");
    assert.ok(takeoverJson.takeover.pausedUntil);
    assert.equal(db.botState.paused, 1);

    const releaseRes = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/release", {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          watermarks: [
            {
              channelId: GENERAL_CHANNEL_ID,
              channelName: "general",
              lastHandledMessageId: "1599999999999999999",
            },
          ],
        }),
      }),
      env,
    );
    assert.equal(releaseRes.status, 200);
    assert.equal(db.botState.paused, 0);
    assert.equal(db.botState.paused_by, null);
    assert.equal(db.botState.paused_until, null);
    assert.equal(
      db.watermarks.get(GENERAL_CHANNEL_ID)?.last_handled_message_id,
      "1599999999999999999",
    );
  });

  it("returns live memory and stage from GET /admin/memory", async () => {
    const db = new InMemoryD1();
    db.botState.total_interactions = 78;

    const res = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/memory", {
        headers: { Authorization: "Bearer secret-123" },
      }),
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
        ADMIN_TOKEN: "secret-123",
      },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean;
      stage: { stage: number; title: string };
      memory: { totalInteractions: number; quirks: string[] };
    };
    assert.equal(body.ok, true);
    assert.equal(body.stage.stage, 4);
    assert.equal(body.stage.title, "Elder Stoic");
    assert.equal(body.memory.totalInteractions, 78);
    assert.equal(body.memory.quirks.length, 1);
  });

  it("composes draft and sent messages through Gemini using live D1 memory and sanitizes pings", async () => {
    const db = new InMemoryD1();
    db.botState.total_interactions = 78;
    let seenSystemInstruction = "";
    let discordPosts = 0;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.includes("discord.com/api/v10/channels/") && method === "GET") {
        return Response.json([
          makeMsg("1585000000000000001", "228860622593327104", "mhmdm", "you awake bob?"),
        ]);
      }
      if (url.includes("discord.com/api/v10/channels/") && method === "POST") {
        discordPosts += 1;
        const body = JSON.parse(String(init?.body)) as { content: string };
        return Response.json({
          id: "1585000000000000002",
          channel_id: GENERAL_CHANNEL_ID,
          content: body.content,
        });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        const payload = JSON.parse(String(init?.body)) as {
          system_instruction: { parts: Array<{ text: string }> };
        };
        seenSystemInstruction = payload.system_instruction.parts[0].text;
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      content: "Unfortunately @everyone, yes.",
                      logSummary: "Confirmed awake status dryly.",
                      memoryUpdate: null,
                    }),
                  },
                ],
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const env = {
      DB: db,
      DISCORD_BOT_TOKEN: "test-discord-token",
      GEMINI_API_KEY: "test-gemini-key",
      GEMINI_MODEL: "gemini-helium",
      ADMIN_TOKEN: "secret-123",
    };

    const draftRes = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/compose", {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          prompt: "Confirm you are awake.",
          channelId: GENERAL_CHANNEL_ID,
          send: false,
        }),
      }),
      env,
      mockFetch,
    );
    assert.equal(draftRes.status, 200);
    const draftBody = (await draftRes.json()) as {
      content: string;
      stage: number;
      sent: null;
    };
    assert.equal(draftBody.content, "Unfortunately @\u200beveryone, yes.");
    assert.equal(draftBody.stage, 4);
    assert.equal(draftBody.sent, null);
    assert.equal(discordPosts, 0);
    assert.equal(seenSystemInstruction.includes("Stage 4 — Elder Stoic"), true);

    const sendRes = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/compose", {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          prompt: "Confirm you are awake.",
          channelId: GENERAL_CHANNEL_ID,
          replyToMessageId: "1585000000000000001",
          send: true,
        }),
      }),
      env,
      mockFetch,
    );
    assert.equal(sendRes.status, 200);
    const sendBody = (await sendRes.json()) as {
      totalInteractions: number;
      sent: { id: string; content: string } | null;
    };
    assert.equal(discordPosts, 1);
    assert.equal(sendBody.sent?.id, "1585000000000000002");
    assert.equal(sendBody.totalInteractions, 79);
    assert.equal(db.botState.total_interactions, 79);
    assert.equal(
      db.watermarks.get(GENERAL_CHANNEL_ID)?.last_handled_message_id,
      "1585000000000000002",
    );
    assert.equal(db.logs.length, 1);
  });

  it("syncs watermark and logs via POST /admin/sync", async () => {
    const db = new InMemoryD1();

    const res = await handleAdminRequest(
      new Request("https://example.workers.dev/admin/sync", {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          channelId: GENERAL_CHANNEL_ID,
          channelName: "general",
          lastHandledMessageId: "1586000000000000001",
          interactionsDelta: 1,
          logSummary: "Synced local reply.",
        }),
      }),
      {
        DB: db,
        DISCORD_BOT_TOKEN: "test-discord-token",
        GEMINI_API_KEY: "test-gemini-key",
        ADMIN_TOKEN: "secret-123",
      },
    );
    assert.equal(res.status, 200);
    assert.equal(db.botState.total_interactions, 6);
    assert.equal(
      db.watermarks.get(GENERAL_CHANNEL_ID)?.last_handled_message_id,
      "1586000000000000001",
    );
    assert.equal(db.logs.length, 1);
  });
});
