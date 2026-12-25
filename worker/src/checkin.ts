import {
  ACTIVE_CHANNELS,
  DEFAULT_GEMINI_MODEL,
  GENERAL_CHANNEL_ID,
  MESSAGES_PER_CHANNEL,
  getEvolutionStage,
} from "./constants.ts";
import {
  advanceChannelWatermarks,
  clearTakeoverState,
  getTakeoverState,
  loadMemory,
  recordSuccessfulRun,
} from "./db.ts";
import { fetchChannelMessages, sendChannelMessage } from "./discord.ts";
import { extractUnhandledBursts } from "./filter.ts";
import { generateCheckInPlan, generateMorningGreeting } from "./gemini.ts";
import {
  buildCheckInPrompt,
  buildMorningGreetingPrompt,
  buildSystemInstruction,
  sanitizeReply,
} from "./persona.ts";
import {
  getBeirutNow,
  isActiveCheckInHour,
  shouldSendMorningGreeting,
} from "./time.ts";
import type {
  CheckInResult,
  DiscordMessage,
  InteractionLogEntry,
  MemoryAddition,
  MessageBurst,
  WorkerEnv,
} from "./types.ts";

export interface RunCheckInOptions {
  now?: Date;
  fetchImpl?: typeof fetch;
  forceActiveHours?: boolean;
}

export async function runCheckIn(
  env: WorkerEnv,
  options: RunCheckInOptions = {},
): Promise<CheckInResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  const beirut = getBeirutNow(now);
  const model = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;

  if (!options.forceActiveHours && !isActiveCheckInHour(beirut.hour)) {
    const skipped: CheckInResult = {
      skipped: true,
      reason: "outside_active_hours",
      beirutDate: beirut.date,
      beirutHour: beirut.hour,
      scannedChannels: 0,
      failedChannels: [],
      burstsFound: 0,
      ignoredBursts: 0,
      repliesSent: [],
      morningGreetingSent: null,
      totalInteractionsAfter: 0,
      stageAfter: 1,
      memoryUpdated: false,
    };
    console.log(JSON.stringify({ event: "checkin_skipped", ...skipped }));
    return skipped;
  }

  const takeover = await getTakeoverState(env.DB);
  if (takeover.paused) {
    const nowMs = now.getTime();
    const expired =
      takeover.pausedUntil !== null &&
      !Number.isNaN(Date.parse(takeover.pausedUntil)) &&
      Date.parse(takeover.pausedUntil) <= nowMs;

    if (expired) {
      await clearTakeoverState(env.DB);
      console.log(
        JSON.stringify({
          event: "takeover_auto_expired",
          previousPausedBy: takeover.pausedBy,
          pausedUntil: takeover.pausedUntil,
        }),
      );
    } else {
      const skipped: CheckInResult = {
        skipped: true,
        reason: "hijacked_by_local",
        beirutDate: beirut.date,
        beirutHour: beirut.hour,
        scannedChannels: 0,
        failedChannels: [],
        burstsFound: 0,
        ignoredBursts: 0,
        repliesSent: [],
        morningGreetingSent: null,
        totalInteractionsAfter: 0,
        stageAfter: 1,
        memoryUpdated: false,
      };
      console.log(JSON.stringify({ event: "checkin_skipped", ...skipped }));
      return skipped;
    }
  }

  const memory = await loadMemory(env.DB);
  const failedChannels: string[] = [];
  const scannedChannelResults: Array<{
    channelId: string;
    channelName: string;
    newestMessageId: string | null;
    hasBursts: boolean;
  }> = [];
  const allBursts: MessageBurst[] = [];
  const contextByChannel: Record<string, DiscordMessage[]> = {};

  for (const ch of ACTIVE_CHANNELS) {
    try {
      const messages = await fetchChannelMessages(
        env.DISCORD_BOT_TOKEN,
        ch.id,
        MESSAGES_PER_CHANNEL,
        fetchImpl,
      );
      const watermark = memory.watermarks[ch.id]?.lastHandledMessageId ?? null;
      const extracted = extractUnhandledBursts(
        ch.id,
        ch.name,
        messages,
        watermark,
      );
      scannedChannelResults.push({
        channelId: ch.id,
        channelName: ch.name,
        newestMessageId: extracted.newestMessageId,
        hasBursts: extracted.bursts.length > 0,
      });
      if (extracted.bursts.length > 0) {
        allBursts.push(...extracted.bursts);
        contextByChannel[ch.id] = extracted.recentContext;
      }
    } catch (err) {
      failedChannels.push(ch.id);
      console.error(
        JSON.stringify({
          event: "channel_scan_error",
          channelId: ch.id,
          channelName: ch.name,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  const systemInstruction = buildSystemInstruction(memory);
  const repliesSent: CheckInResult["repliesSent"] = [];
  const logEntries: InteractionLogEntry[] = [];
  const blockedWatermarkChannels = new Set<string>();
  let ignoredBursts = 0;
  let memoryUpdate: MemoryAddition | null = null;
  let interactionsDelta = 0;

  if (allBursts.length > 0) {
    const allowedTargets = new Map<string, MessageBurst>();
    for (const burst of allBursts) {
      allowedTargets.set(`${burst.channelId}:${burst.replyToMessageId}`, burst);
    }

    try {
      const prompt = buildCheckInPrompt(allBursts, contextByChannel);
      const plan = await generateCheckInPlan(
        env.GEMINI_API_KEY,
        model,
        systemInstruction,
        prompt,
        fetchImpl,
      );

      const usedTargets = new Set<string>();
      for (const planned of plan.replies) {
        const targetKey = `${planned.channelId}:${planned.replyToMessageId}`;
        const matchedBurst = allowedTargets.get(targetKey);
        if (!matchedBurst || usedTargets.has(targetKey)) {
          continue;
        }
        if (planned.action === "ignore") {
          usedTargets.add(targetKey);
          ignoredBursts += 1;
          continue;
        }
        const safeContent = sanitizeReply(planned.content);
        if (!safeContent) {
          continue;
        }
        usedTargets.add(targetKey);

        try {
          const sent = await sendChannelMessage(
            env.DISCORD_BOT_TOKEN,
            matchedBurst.channelId,
            safeContent,
            matchedBurst.replyToMessageId,
            fetchImpl,
          );
          repliesSent.push({
            channelId: matchedBurst.channelId,
            channelName: matchedBurst.channelName,
            replyToMessageId: matchedBurst.replyToMessageId,
            sentMessageId: sent.id,
            content: safeContent,
          });
          interactionsDelta += 1;
        } catch (sendErr) {
          blockedWatermarkChannels.add(matchedBurst.channelId);
          console.error(
            JSON.stringify({
              event: "discord_reply_error",
              channelId: matchedBurst.channelId,
              replyToMessageId: matchedBurst.replyToMessageId,
              error:
                sendErr instanceof Error ? sendErr.message : String(sendErr),
            }),
          );
        }
      }

      // If any burst in a channel was skipped/unanswered, do not advance that channel's watermark.
      for (const [targetKey, burst] of allowedTargets.entries()) {
        if (!usedTargets.has(targetKey)) {
          blockedWatermarkChannels.add(burst.channelId);
        }
      }

      if (repliesSent.length > 0) {
        const channelList = Array.from(
          new Set(repliesSent.map((r) => r.channelName)),
        ).join(", ");
        const summary =
          plan.logSummary?.trim() ||
          `Replied to ${repliesSent.length} message burst(s).`;
        logEntries.push({
          date: beirut.date,
          channelName: channelList,
          summary,
        });

        if (plan.memoryUpdate && plan.memoryUpdate.value?.trim()) {
          memoryUpdate = plan.memoryUpdate;
        }
      }
    } catch (geminiErr) {
      // Do not advance watermarks on any channel with pending bursts if Gemini fails.
      for (const burst of allBursts) {
        blockedWatermarkChannels.add(burst.channelId);
      }
      console.error(
        JSON.stringify({
          event: "gemini_checkin_error",
          bursts: allBursts.length,
          error:
            geminiErr instanceof Error ? geminiErr.message : String(geminiErr),
        }),
      );
    }
  }

  // Advance watermarks only for channels that scanned cleanly and had all bursts handled.
  const watermarkUpdates = scannedChannelResults
    .filter((ch) => {
      if (blockedWatermarkChannels.has(ch.channelId)) return false;
      const prev = memory.watermarks[ch.channelId];
      return (
        !prev ||
        prev.lastHandledMessageId !== ch.newestMessageId ||
        prev.lastChecked !== beirut.date
      );
    })
    .map((ch) => ({
      channelId: ch.channelId,
      channelName: ch.channelName,
      lastHandledMessageId: ch.newestMessageId,
    }));

  if (watermarkUpdates.length > 0) {
    await advanceChannelWatermarks(env.DB, watermarkUpdates, beirut.date);
  }

  let morningGreetingSent: CheckInResult["morningGreetingSent"] = null;
  let morningGreetingDate: string | undefined;

  if (
    shouldSendMorningGreeting(
      beirut.date,
      beirut.hour,
      memory.lastMorningGreeting,
    )
  ) {
    try {
      const greetingPrompt = buildMorningGreetingPrompt(
        memory,
        beirut.date,
        beirut.hour,
      );
      const greeting = await generateMorningGreeting(
        env.GEMINI_API_KEY,
        model,
        systemInstruction,
        greetingPrompt,
        fetchImpl,
      );
      const safeGreeting = sanitizeReply(greeting.content);
      if (safeGreeting) {
        const sent = await sendChannelMessage(
          env.DISCORD_BOT_TOKEN,
          GENERAL_CHANNEL_ID,
          safeGreeting,
          undefined,
          fetchImpl,
        );
        morningGreetingSent = {
          sentMessageId: sent.id,
          content: safeGreeting,
        };
        morningGreetingDate = beirut.date;
        logEntries.push({
          date: beirut.date,
          channelName: "general",
          summary:
            greeting.logSummary?.trim() || "Sent daily morning greeting.",
        });
      }
    } catch (greetingErr) {
      console.error(
        JSON.stringify({
          event: "morning_greeting_error",
          error:
            greetingErr instanceof Error
              ? greetingErr.message
              : String(greetingErr),
        }),
      );
    }
  }

  await recordSuccessfulRun(env.DB, {
    interactionsDelta,
    updatedDate: beirut.date,
    morningGreetingDate,
    memoryUpdate,
    logEntries,
  });

  const totalInteractionsAfter = memory.totalInteractions + interactionsDelta;
  const stageInfo = getEvolutionStage(totalInteractionsAfter);

  const result: CheckInResult = {
    skipped: false,
    beirutDate: beirut.date,
    beirutHour: beirut.hour,
    scannedChannels: scannedChannelResults.length,
    failedChannels,
    burstsFound: allBursts.length,
    ignoredBursts,
    repliesSent,
    morningGreetingSent,
    totalInteractionsAfter,
    stageAfter: stageInfo.stage,
    memoryUpdated: memoryUpdate !== null,
  };

  console.log(JSON.stringify({ event: "checkin_complete", ...result }));
  return result;
}
