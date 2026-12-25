import {
  BOT_ROLE_ID,
  BOT_USER_ID,
  CONTEXT_MESSAGES_PER_CHANNEL,
} from "./constants.ts";
import type { DiscordMessage, MessageBurst } from "./types.ts";

const BOB_NAME_REGEX = /\b(?:enforcer\s+)?bob\b/i;

function toSnowflake(id: string): bigint {
  return BigInt(id);
}

export function isNewerSnowflake(
  id: string,
  watermark: string | null,
): boolean {
  if (!watermark) {
    return true;
  }
  return toSnowflake(id) > toSnowflake(watermark);
}

export function newestSnowflake(
  ids: readonly string[],
  fallback: string | null,
): string | null {
  let newest = fallback;
  for (const id of ids) {
    if (isNewerSnowflake(id, newest)) {
      newest = id;
    }
  }
  return newest;
}

export function isDirectedAtBob(
  msg: DiscordMessage,
  messageById: ReadonlyMap<string, DiscordMessage>,
): boolean {
  if (msg.author.bot || msg.author.id === BOT_USER_ID) {
    return false;
  }

  const content = msg.content ?? "";

  if (
    content.includes(`<@${BOT_USER_ID}>`) ||
    content.includes(`<@!${BOT_USER_ID}>`) ||
    content.includes(`<@&${BOT_ROLE_ID}>`)
  ) {
    return true;
  }

  if (msg.referenced_message?.author?.id === BOT_USER_ID) {
    return true;
  }

  const referencedId = msg.message_reference?.message_id;
  if (referencedId) {
    const referenced = messageById.get(referencedId);
    if (referenced?.author.id === BOT_USER_ID) {
      return true;
    }
  }

  return BOB_NAME_REGEX.test(content);
}

export interface ChannelExtractionResult {
  newestMessageId: string | null;
  bursts: MessageBurst[];
  recentContext: DiscordMessage[];
}

export function extractUnhandledBursts(
  channelId: string,
  channelName: string,
  messages: readonly DiscordMessage[],
  watermark: string | null,
): ChannelExtractionResult {
  const sorted = [...messages].sort((a, b) => {
    const diff = toSnowflake(a.id) - toSnowflake(b.id);
    if (diff < 0n) return -1;
    if (diff > 0n) return 1;
    return 0;
  });

  const messageById = new Map<string, DiscordMessage>();
  for (const msg of sorted) {
    messageById.set(msg.id, msg);
  }

  const newestMessageId = newestSnowflake(
    sorted.map((m) => m.id),
    watermark,
  );

  const directed = sorted.filter(
    (msg) =>
      isNewerSnowflake(msg.id, watermark) && isDirectedAtBob(msg, messageById),
  );

  // Group all unhandled messages from the same author in this channel check-in into one burst.
  const burstsByAuthor = new Map<string, MessageBurst>();
  for (const msg of directed) {
    const existing = burstsByAuthor.get(msg.author.id);
    if (existing) {
      existing.messages.push(msg);
      existing.replyToMessageId = msg.id;
    } else {
      burstsByAuthor.set(msg.author.id, {
        channelId,
        channelName,
        authorId: msg.author.id,
        authorUsername: msg.author.username,
        replyToMessageId: msg.id,
        messages: [msg],
      });
    }
  }

  const recentContext = sorted.slice(-CONTEXT_MESSAGES_PER_CHANNEL);

  return {
    newestMessageId,
    bursts: Array.from(burstsByAuthor.values()),
    recentContext,
  };
}
