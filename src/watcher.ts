import { spawn } from "node:child_process";
import fs from "node:fs";
import { Client, GatewayIntentBits, Message } from "discord.js";
import { loadEnv } from "./env.js";

loadEnv();

const BOT_USER_ID = "1584543475532173384";
const BOT_ROLE_ID = "1584545639457624135";
const WATCHED_CHANNEL_IDS = new Set([
  "543915594236297225", // general
  "1150051202856394863", // gaming-chat
  "1584554072986492978", // clips-and-media
  "1584556761631953080", // watch-and-recs
  "1584555363360047215", // staff-chat
  "695193159017168976", // welcome
]);

const TIMEZONE = "Asia/Beirut";
const QUIET_END_HOUR = 9; // Quiet hours: 00:00-08:59; active: 09:00-23:59
const DEBOUNCE_MS = 10_000;
const COOLDOWN_MS = 45_000;
const AGENTAPI_EXE =
  "C:\\Users\\PC\\AppData\\Local\\Programs\\antigravity\\resources\\bin\\language_server.exe";
const MODEL_ID = "gemini-helium";

const USER_MENTION_RE = new RegExp(`<@!?${BOT_USER_ID}>`);
const ROLE_MENTION_RE = new RegExp(`<@&${BOT_ROLE_ID}>`);
const NAME_MENTION_RE = /\b(?:enforcer\s+)?bob\b/i;

const token = process.env.DISCORD_BOT_TOKEN?.trim();
const guildId = process.env.DISCORD_GUILD_ID?.trim();
if (!token || !guildId) {
  console.error(
    "[bob-watcher] Missing DISCORD_BOT_TOKEN or DISCORD_GUILD_ID in environment."
  );
  process.exit(1);
}

const beirutHourFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE,
  hour: "numeric",
  hour12: false,
});

function getBeirutHour(date = new Date()): number {
  const raw = Number(beirutHourFormatter.format(date));
  return raw === 24 ? 0 : raw;
}

function isQuietHours(date = new Date()): boolean {
  return getBeirutHour(date) < QUIET_END_HOUR;
}

async function isDirectedAtBob(message: Message): Promise<boolean> {
  if (message.author.bot || message.author.id === BOT_USER_ID) return false;
  if (message.guildId !== guildId) return false;
  if (!WATCHED_CHANNEL_IDS.has(message.channelId)) return false;

  const content = message.content ?? "";
  if (
    message.mentions.users.has(BOT_USER_ID) ||
    USER_MENTION_RE.test(content) ||
    ROLE_MENTION_RE.test(content) ||
    NAME_MENTION_RE.test(content)
  ) {
    return true;
  }

  if (message.reference?.messageId) {
    const referenced = await message.fetchReference().catch(() => null);
    if (referenced?.author.id === BOT_USER_ID) {
      return true;
    }
  }

  return false;
}

let debounceTimer: NodeJS.Timeout | null = null;
let inFlight = false;
let pendingFollowUp = false;
let lastSpawnAt = 0;
const pendingChannels = new Set<string>();

function buildPrompt(channelIds: string[]): string {
  const channelHint = channelIds.join(", ");
  return (
    `You are Enforcer Bob responding in real time on the Family Discord server from workspace c:\\Users\\PC\\Projects\\Discord Enforcer. ` +
    `Triggered by new message(s) directed at Bob in channel ID(s): ${channelHint}. ` +
    `1. Read AGENTS.md and BOB_MEMORY.md first. ` +
    `2. Check the triggered channel(s) and other active channels (general 543915594236297225, gaming-chat 1150051202856394863, clips-and-media 1584554072986492978, watch-and-recs 1584556761631953080, staff-chat 1584555363360047215, welcome 695193159017168976, limit 25) using discord-enforcer MCP tools if available, or C:\\Program Files\\nodejs\\node.exe invoking c:\\Users\\PC\\Projects\\Discord Enforcer\\dist\\index.js via @modelcontextprotocol/sdk StdioClientTransport (never read or print .env). ` +
    `3. Reply in character (cool, stoic, bone-dry deadpan, calibrated to current evolution stage, one clean reply per burst/thread) using send_message with replyToMessageId only to unhandled messages directed at Bob newer than each channel's last_handled_message_id. Do not double-text or interrupt unrelated banter. ` +
    `4. Update BOB_MEMORY.md honestly: advance last_handled_message_id watermarks, increment total_interactions for genuine exchanges, update Last Updated, add at most 1 grounded quirk/callback/impression if earned, and append a concise dated Interaction Log entry. ` +
    `5. If BOB_MEMORY.md changed, stage and commit ONLY BOB_MEMORY.md using C:\\Program Files\\Git\\cmd\\git.exe (never stage or commit .env). ` +
    `6. Summarize concisely what was found, each reply sent (with message ID/link), and updated stage/interaction count.`
  );
}

function scheduleTrigger(channelId: string): void {
  pendingChannels.add(channelId);
  if (debounceTimer) return;

  const sinceLast = Date.now() - lastSpawnAt;
  const cooldownWait = Math.max(0, COOLDOWN_MS - sinceLast);
  const waitMs = Math.max(DEBOUNCE_MS, cooldownWait);

  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    if (inFlight) {
      pendingFollowUp = true;
      return;
    }
    if (isQuietHours()) {
      console.error(
        `[bob-watcher] Quiet hours active (${getBeirutHour()}:xx ${TIMEZONE}); skipping trigger.`
      );
      pendingChannels.clear();
      return;
    }
    spawnAgentRun();
  }, waitMs);
}

function spawnAgentRun(): void {
  const triggered = Array.from(pendingChannels);
  pendingChannels.clear();
  if (triggered.length === 0) return;

  inFlight = true;
  lastSpawnAt = Date.now();
  const prompt = buildPrompt(triggered);

  console.error(
    `[bob-watcher] Triggering Bob (${MODEL_ID}) for channel(s): ${triggered.join(", ")}`
  );

  const child = spawn(
    AGENTAPI_EXE,
    [
      "agentapi",
      "new-conversation",
      `--model=${MODEL_ID}`,
      "--title=Enforcer Bob Reply",
      "--",
      prompt,
    ],
    {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  child.stdout?.on("data", (chunk: Buffer) => {
    const line = chunk.toString("utf8").trim();
    if (line) console.error(`[bob-watcher][agentapi] ${line}`);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const line = chunk.toString("utf8").trim();
    if (line) console.error(`[bob-watcher][agentapi-err] ${line}`);
  });

  const finish = (label: string) => {
    if (!inFlight) return;
    inFlight = false;
    console.error(`[bob-watcher] agentapi finished (${label}).`);
    if (pendingFollowUp || pendingChannels.size > 0) {
      pendingFollowUp = false;
      const firstChannel = Array.from(pendingChannels)[0];
      if (firstChannel) {
        scheduleTrigger(firstChannel);
      }
    }
  };

  child.once("error", (err) => finish(`error: ${err.message}`));
  child.once("close", (code) => finish(`exit code ${code}`));
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

client.once("clientReady", async () => {
  const hour = getBeirutHour();
  const quiet = isQuietHours();
  console.error(
    `[bob-watcher] Connected as ${client.user?.tag ?? "unknown"} | ${TIMEZONE} hour=${hour} quiet=${quiet}`
  );

  if (process.env.WATCHER_SMOKE_TEST === "1") {
    try {
      const guild = await client.guilds.fetch(guildId);
      const exeExists = fs.existsSync(AGENTAPI_EXE);
      if (!exeExists) {
        throw new Error(`Missing agentapi executable: ${AGENTAPI_EXE}`);
      }
      console.log(
        `WATCHER_SMOKE_TEST_OK guild="${guild.name}" (${guild.id}) exeExists=${exeExists} beirutHour=${hour} quiet=${quiet} model=${MODEL_ID}`
      );
      await client.destroy();
      process.exit(0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`WATCHER_SMOKE_TEST_FAILED: ${msg}`);
      await client.destroy().catch(() => {});
      process.exit(1);
    }
  }
});

client.on("messageCreate", async (message) => {
  try {
    if (!(await isDirectedAtBob(message))) return;

    if (isQuietHours()) {
      console.error(
        `[bob-watcher] Ignored mention in ${message.channelId} during quiet hours (${getBeirutHour()}:xx ${TIMEZONE}).`
      );
      return;
    }

    console.error(
      `[bob-watcher] Matched message ${message.id} from ${message.author.username} in ${message.channelId}.`
    );
    scheduleTrigger(message.channelId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[bob-watcher] messageCreate error: ${msg}`);
  }
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.error(`[bob-watcher] Received ${signal}, shutting down.`);
    if (debounceTimer) clearTimeout(debounceTimer);
    client
      .destroy()
      .catch(() => {})
      .finally(() => process.exit(0));
  });
}

client.login(token).catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[bob-watcher] Login failed: ${msg}`);
  process.exit(1);
});
