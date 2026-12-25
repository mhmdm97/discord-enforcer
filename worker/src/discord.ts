import { MESSAGES_PER_CHANNEL } from "./constants.ts";
import type { DiscordMessage } from "./types.ts";

const DISCORD_API_BASE = "https://discord.com/api/v10";

export async function fetchChannelMessages(
  token: string,
  channelId: string,
  limit: number = MESSAGES_PER_CHANNEL,
  fetchImpl: typeof fetch = fetch,
): Promise<DiscordMessage[]> {
  const url = `${DISCORD_API_BASE}/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}`;
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      Authorization: `Bot ${token}`,
      "User-Agent": "EnforcerBobWorker/1.0",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Discord GET messages failed for channel ${channelId}: HTTP ${response.status}`,
    );
  }

  const data = (await response.json()) as unknown;
  if (!Array.isArray(data)) {
    throw new Error(
      `Discord GET messages returned unexpected payload for channel ${channelId}`,
    );
  }

  return data as DiscordMessage[];
}

export interface SentDiscordMessage {
  id: string;
  channel_id: string;
  content: string;
}

export async function sendChannelMessage(
  token: string,
  channelId: string,
  content: string,
  replyToMessageId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SentDiscordMessage> {
  const url = `${DISCORD_API_BASE}/channels/${encodeURIComponent(channelId)}/messages`;
  const body: Record<string, unknown> = {
    content,
    // Prevent accidental @everyone / @here or unintended role pings.
    allowed_mentions: {
      parse: [],
      replied_user: true,
    },
  };

  if (replyToMessageId) {
    body.message_reference = {
      message_id: replyToMessageId,
      fail_if_not_exists: false,
    };
  }

  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bot ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "EnforcerBobWorker/1.0",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(
      `Discord POST message failed for channel ${channelId}: HTTP ${response.status}`,
    );
  }

  const sent = (await response.json()) as SentDiscordMessage;
  return sent;
}
