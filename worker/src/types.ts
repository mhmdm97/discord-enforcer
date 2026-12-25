export interface D1ResultLike<T = unknown> {
  results: T[];
  success: boolean;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<D1ResultLike<unknown>>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface WorkerEnv {
  DB: D1DatabaseLike;
  DISCORD_BOT_TOKEN: string;
  GEMINI_API_KEY: string;
  GEMINI_MODEL?: string;
  ADMIN_TOKEN?: string;
}

export interface Env {
  DB: D1Database;
  DISCORD_BOT_TOKEN: string;
  GEMINI_API_KEY: string;
  GEMINI_MODEL?: string;
  ADMIN_TOKEN?: string;
}

export interface TakeoverState {
  paused: boolean;
  pausedBy: string | null;
  pausedUntil: string | null;
}

export interface DiscordUser {
  id: string;
  username: string;
  bot?: boolean;
}

export interface DiscordMessage {
  id: string;
  channel_id?: string;
  author: DiscordUser;
  content: string;
  timestamp: string;
  edited_timestamp?: string | null;
  attachments?: Array<{ id: string; filename: string; url: string }>;
  embeds?: unknown[];
  message_reference?: { message_id?: string | null } | null;
  referenced_message?: DiscordMessage | null;
}

export interface MessageBurst {
  channelId: string;
  channelName: string;
  authorId: string;
  authorUsername: string;
  replyToMessageId: string;
  messages: DiscordMessage[];
}

export interface ChannelWatermark {
  channelId: string;
  channelName: string;
  lastHandledMessageId: string | null;
  lastChecked: string;
}

export interface ServerLoreEntry {
  title: string;
  detail: string;
}

export interface MemberImpression {
  userId: string;
  username: string;
  note: string;
  updatedAt: string;
}

export interface InteractionLogEntry {
  date: string;
  channelName: string;
  summary: string;
}

export interface BobMemory {
  totalInteractions: number;
  lastUpdated: string;
  lastMorningGreeting: string;
  takeover: TakeoverState;
  watermarks: Record<string, ChannelWatermark>;
  quirks: string[];
  lore: ServerLoreEntry[];
  impressions: MemberImpression[];
  recentLog: InteractionLogEntry[];
}

export interface CheckInReplyPlan {
  channelId: string;
  replyToMessageId: string;
  action: "reply" | "ignore";
  content: string;
}

export interface MemoryAddition {
  type: "quirk" | "lore" | "impression";
  key: string;
  value: string;
  username?: string;
}

export interface GeminiCheckInResponse {
  replies: CheckInReplyPlan[];
  memoryUpdate: MemoryAddition | null;
  logSummary: string;
}

export interface GeminiGreetingResponse {
  content: string;
  logSummary: string;
}

export interface GeminiComposeResponse {
  content: string;
  logSummary: string;
  memoryUpdate: MemoryAddition | null;
}

export interface AdminTakeoverRequest {
  pausedBy?: string;
  durationMinutes?: number | null;
}

export interface AdminReleaseRequest {
  watermarks?: Array<{
    channelId: string;
    channelName: string;
    lastHandledMessageId: string | null;
  }>;
}

export interface AdminComposeRequest {
  prompt: string;
  channelId?: string;
  channelName?: string;
  replyToMessageId?: string;
  contextMessages?: DiscordMessage[];
  send?: boolean;
  incrementInteraction?: boolean;
}

export interface AdminComposeResponse {
  ok: true;
  content: string;
  logSummary: string;
  memoryUpdate: MemoryAddition | null;
  stage: 1 | 2 | 3 | 4;
  stageTitle: string;
  totalInteractions: number;
  model: string;
  sent: {
    id: string;
    channelId: string;
    content: string;
  } | null;
}

export interface AdminSyncRequest {
  channelId?: string;
  channelName?: string;
  lastHandledMessageId?: string;
  interactionsDelta?: number;
  logSummary?: string;
  memoryUpdate?: MemoryAddition | null;
}

export interface CheckInResult {
  skipped: boolean;
  reason?: string;
  beirutDate: string;
  beirutHour: number;
  scannedChannels: number;
  failedChannels: string[];
  burstsFound: number;
  ignoredBursts: number;
  repliesSent: Array<{
    channelId: string;
    channelName: string;
    replyToMessageId: string;
    sentMessageId: string;
    content: string;
  }>;
  morningGreetingSent: {
    sentMessageId: string;
    content: string;
  } | null;
  totalInteractionsAfter: number;
  stageAfter: number;
  memoryUpdated: boolean;
}
