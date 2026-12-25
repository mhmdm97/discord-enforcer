import {
  ACTIVE_CHANNELS,
  DEFAULT_GEMINI_MODEL,
  getEvolutionStage,
} from "./constants.ts";
import {
  advanceChannelWatermarks,
  loadMemory,
  recordSuccessfulRun,
  setTakeoverState,
} from "./db.ts";
import { fetchChannelMessages, sendChannelMessage } from "./discord.ts";
import { generateAdminMessage } from "./gemini.ts";
import {
  buildAdminComposePrompt,
  buildSystemInstruction,
  sanitizeReply,
} from "./persona.ts";
import { getBeirutNow } from "./time.ts";
import type {
  AdminComposeRequest,
  AdminComposeResponse,
  AdminReleaseRequest,
  AdminSyncRequest,
  AdminTakeoverRequest,
  DiscordMessage,
  WorkerEnv,
} from "./types.ts";

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return new Uint8Array(digest);
}

export async function verifyAdminAuth(
  request: Request,
  env: WorkerEnv,
): Promise<Response | null> {
  const expected = env.ADMIN_TOKEN?.trim();
  if (!expected) {
    return Response.json(
      { ok: false, error: "ADMIN_TOKEN not configured" },
      { status: 503 },
    );
  }

  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const provided = header.slice("Bearer ".length).trim();
  if (!provided) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const [providedHash, expectedHash] = await Promise.all([
    sha256Bytes(provided),
    sha256Bytes(expected),
  ]);

  let diff = 0;
  for (let i = 0; i < expectedHash.length; i++) {
    diff |= providedHash[i] ^ expectedHash[i];
  }

  if (diff !== 0) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  return null;
}

async function readJsonBody<T>(request: Request): Promise<T | null> {
  const text = await request.text();
  if (!text.trim()) {
    return null;
  }
  return JSON.parse(text) as T;
}

function resolveChannelName(channelId?: string, channelName?: string): string {
  if (channelName?.trim()) {
    return channelName.trim();
  }
  if (channelId) {
    const known = ACTIVE_CHANNELS.find((ch) => ch.id === channelId);
    if (known) {
      return known.name;
    }
    return channelId;
  }
  return "direct";
}

export async function handleAdminRequest(
  request: Request,
  env: WorkerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const authError = await verifyAdminAuth(request, env);
  if (authError) {
    return authError;
  }

  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

  try {
    if (method === "GET" && path === "/admin/status") {
      const memory = await loadMemory(env.DB);
      const stage = getEvolutionStage(memory.totalInteractions);
      return Response.json({
        ok: true,
        worker: "enforcer-bob-worker",
        model,
        stage,
        totalInteractions: memory.totalInteractions,
        lastUpdated: memory.lastUpdated,
        lastMorningGreeting: memory.lastMorningGreeting,
        takeover: memory.takeover,
      });
    }

    if (method === "GET" && path === "/admin/memory") {
      const memory = await loadMemory(env.DB);
      const stage = getEvolutionStage(memory.totalInteractions);
      return Response.json({
        ok: true,
        stage,
        memory,
      });
    }

    if (method === "POST" && path === "/admin/takeover") {
      const body = (await readJsonBody<AdminTakeoverRequest>(request)) ?? {};
      const pausedBy = body.pausedBy?.trim() || "antigravity-local";
      const pausedUntil =
        typeof body.durationMinutes === "number" && body.durationMinutes > 0
          ? new Date(Date.now() + body.durationMinutes * 60_000).toISOString()
          : null;

      const takeover = await setTakeoverState(env.DB, {
        paused: true,
        pausedBy,
        pausedUntil,
      });
      console.log(JSON.stringify({ event: "takeover_enabled", ...takeover }));
      return Response.json({ ok: true, takeover });
    }

    if (method === "POST" && path === "/admin/release") {
      const body = (await readJsonBody<AdminReleaseRequest>(request)) ?? {};
      const beirut = getBeirutNow();

      if (body.watermarks && body.watermarks.length > 0) {
        await advanceChannelWatermarks(env.DB, body.watermarks, beirut.date);
      }

      const takeover = await setTakeoverState(env.DB, {
        paused: false,
        pausedBy: null,
        pausedUntil: null,
      });
      console.log(
        JSON.stringify({
          event: "takeover_released",
          watermarksSynced: body.watermarks?.length ?? 0,
        }),
      );
      return Response.json({ ok: true, takeover });
    }

    if (method === "POST" && path === "/admin/compose") {
      const body = await readJsonBody<AdminComposeRequest>(request);
      if (!body || !body.prompt?.trim()) {
        return Response.json(
          { ok: false, error: "prompt is required" },
          { status: 400 },
        );
      }

      const memory = await loadMemory(env.DB);
      const resolvedChannelName = resolveChannelName(
        body.channelId,
        body.channelName,
      );

      let contextMessages: DiscordMessage[] = body.contextMessages ?? [];
      if (body.channelId && body.contextMessages === undefined) {
        try {
          const fetched = await fetchChannelMessages(
            env.DISCORD_BOT_TOKEN,
            body.channelId,
            15,
            fetchImpl,
          );
          // Discord returns newest first; sort ascending so prompt reads chronologically.
          contextMessages = [...fetched].reverse();
        } catch (err) {
          console.error(
            JSON.stringify({
              event: "admin_compose_context_error",
              channelId: body.channelId,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }

      const systemInstruction = buildSystemInstruction(memory);
      const userPrompt = buildAdminComposePrompt({
        prompt: body.prompt,
        channelId: body.channelId,
        channelName: resolvedChannelName,
        replyToMessageId: body.replyToMessageId,
        contextMessages,
      });

      const draft = await generateAdminMessage(
        env.GEMINI_API_KEY,
        model,
        systemInstruction,
        userPrompt,
        fetchImpl,
      );
      const safeContent = sanitizeReply(draft.content);

      let sent: AdminComposeResponse["sent"] = null;
      let interactionsDelta = 0;

      if (body.send === true) {
        if (!body.channelId) {
          return Response.json(
            { ok: false, error: "channelId is required when send=true" },
            { status: 400 },
          );
        }
        if (!safeContent) {
          return Response.json(
            { ok: false, error: "Generated reply was empty after sanitization" },
            { status: 400 },
          );
        }

        const posted = await sendChannelMessage(
          env.DISCORD_BOT_TOKEN,
          body.channelId,
          safeContent,
          body.replyToMessageId,
          fetchImpl,
        );
        sent = {
          id: posted.id,
          channelId: posted.channel_id,
          content: safeContent,
        };

        const beirut = getBeirutNow();
        interactionsDelta =
          (body.incrementInteraction ?? Boolean(body.replyToMessageId)) ? 1 : 0;

        await advanceChannelWatermarks(
          env.DB,
          [
            {
              channelId: body.channelId,
              channelName: resolvedChannelName,
              lastHandledMessageId: posted.id,
            },
          ],
          beirut.date,
        );

        await recordSuccessfulRun(env.DB, {
          interactionsDelta,
          updatedDate: beirut.date,
          memoryUpdate: draft.memoryUpdate,
          logEntries: [
            {
              date: beirut.date,
              channelName: resolvedChannelName,
              summary:
                draft.logSummary?.trim() ||
                "Sent owner-directed message via /admin/compose.",
            },
          ],
        });
      }

      const totalInteractions = memory.totalInteractions + interactionsDelta;
      const stage = getEvolutionStage(totalInteractions);

      const response: AdminComposeResponse = {
        ok: true,
        content: safeContent,
        logSummary: draft.logSummary,
        memoryUpdate: draft.memoryUpdate,
        stage: stage.stage,
        stageTitle: stage.title,
        totalInteractions,
        model,
        sent,
      };
      return Response.json(response);
    }

    if (method === "POST" && path === "/admin/sync") {
      const body = (await readJsonBody<AdminSyncRequest>(request)) ?? {};
      const beirut = getBeirutNow();

      if (body.channelId && body.lastHandledMessageId) {
        await advanceChannelWatermarks(
          env.DB,
          [
            {
              channelId: body.channelId,
              channelName: resolveChannelName(body.channelId, body.channelName),
              lastHandledMessageId: body.lastHandledMessageId,
            },
          ],
          beirut.date,
        );
      }

      const interactionsDelta =
        typeof body.interactionsDelta === "number" && body.interactionsDelta > 0
          ? Math.floor(body.interactionsDelta)
          : 0;
      const logEntries = body.logSummary?.trim()
        ? [
            {
              date: beirut.date,
              channelName: resolveChannelName(body.channelId, body.channelName),
              summary: body.logSummary.trim(),
            },
          ]
        : [];

      if (interactionsDelta > 0 || body.memoryUpdate || logEntries.length > 0) {
        await recordSuccessfulRun(env.DB, {
          interactionsDelta,
          updatedDate: beirut.date,
          memoryUpdate: body.memoryUpdate ?? null,
          logEntries,
        });
      }

      return Response.json({ ok: true, synced: true });
    }

    return Response.json({ ok: false, error: "Not Found" }, { status: 404 });
  } catch (err) {
    if (err instanceof SyntaxError) {
      return Response.json(
        { ok: false, error: "Invalid JSON body" },
        { status: 400 },
      );
    }
    console.error(
      JSON.stringify({
        event: "admin_request_error",
        path,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
