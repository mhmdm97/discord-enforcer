import {
  ChannelType,
  Client,
  GatewayIntentBits,
  Guild,
  GuildBasedChannel,
  GuildChannel,
  GuildMember,
  NonThreadGuildBasedChannel,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsString,
  Role,
} from "discord.js";

export type FriendlyChannelType =
  | "text"
  | "voice"
  | "category"
  | "announcement"
  | "stage"
  | "forum";

export const CHANNEL_TYPE_MAP: Record<FriendlyChannelType, ChannelType> = {
  text: ChannelType.GuildText,
  voice: ChannelType.GuildVoice,
  category: ChannelType.GuildCategory,
  announcement: ChannelType.GuildAnnouncement,
  stage: ChannelType.GuildStageVoice,
  forum: ChannelType.GuildForum,
};

const CHANNEL_TYPE_NAMES: Partial<Record<ChannelType, string>> = {
  [ChannelType.GuildText]: "text",
  [ChannelType.GuildVoice]: "voice",
  [ChannelType.GuildCategory]: "category",
  [ChannelType.GuildAnnouncement]: "announcement",
  [ChannelType.GuildStageVoice]: "stage",
  [ChannelType.GuildForum]: "forum",
  [ChannelType.GuildMedia]: "media",
  [ChannelType.PublicThread]: "public_thread",
  [ChannelType.PrivateThread]: "private_thread",
  [ChannelType.AnnouncementThread]: "announcement_thread",
  [ChannelType.GuildDirectory]: "directory",
};

export function getChannelTypeName(type: ChannelType): string {
  return CHANNEL_TYPE_NAMES[type] ?? `unknown(${type})`;
}

export function isNonThreadGuildChannel(
  channel: GuildBasedChannel
): channel is NonThreadGuildBasedChannel {
  return !channel.isThread();
}

let clientInstance: Client | null = null;
let readyPromise: Promise<Client> | null = null;

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function getConfiguredGuildId(): string {
  return getRequiredEnv("DISCORD_GUILD_ID");
}

export function startDiscordLogin(): Promise<Client> {
  if (readyPromise) {
    return readyPromise;
  }

  const token = getRequiredEnv("DISCORD_BOT_TOKEN");
  // Validate guild ID eagerly so config errors surface immediately.
  getConfiguredGuildId();

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
  });

  clientInstance = client;

  readyPromise = new Promise<Client>((resolve, reject) => {
    const onReady = () => {
      cleanup();
      console.error(
        `[discord-enforcer] Connected as ${client.user?.tag ?? "unknown"}`
      );
      resolve(client);
    };

    const onError = (err: Error) => {
      cleanup();
      readyPromise = null;
      client.destroy().catch(() => {});
      clientInstance = null;
      reject(err);
    };

    const cleanup = () => {
      client.off("clientReady", onReady);
      client.off("ready", onReady);
    };

    client.once("clientReady", onReady);
    client.once("ready", onReady);
    client.login(token).catch(onError);
  });

  return readyPromise;
}

export async function shutdownDiscord(): Promise<void> {
  if (clientInstance) {
    const toDestroy = clientInstance;
    clientInstance = null;
    readyPromise = null;
    await toDestroy.destroy();
  }
}

export async function getGuild(): Promise<Guild> {
  const client = await startDiscordLogin();
  const guildId = getConfiguredGuildId();
  const guild = await client.guilds.fetch(guildId);
  return guild;
}

export async function getBotMember(guild: Guild): Promise<GuildMember> {
  return guild.members.me ?? (await guild.members.fetchMe());
}

export async function getGuildChannel(
  guild: Guild,
  channelId: string
): Promise<GuildBasedChannel> {
  const channel = await guild.channels.fetch(channelId);
  if (!channel || channel.guildId !== guild.id) {
    throw new Error(
      `Channel ${channelId} was not found in guild ${guild.id}.`
    );
  }
  return channel;
}

export async function getEditableGuildChannel(
  guild: Guild,
  channelId: string
): Promise<NonThreadGuildBasedChannel> {
  const channel = await getGuildChannel(guild, channelId);
  if (!isNonThreadGuildChannel(channel)) {
    throw new Error(
      `Channel ${channelId} is a thread (${getChannelTypeName(
        channel.type
      )}), not a standard guild channel or category.`
    );
  }
  return channel;
}

export async function getGuildRole(
  guild: Guild,
  roleId: string
): Promise<Role> {
  const role = await guild.roles.fetch(roleId);
  if (!role || role.guild.id !== guild.id) {
    throw new Error(`Role ${roleId} was not found in guild ${guild.id}.`);
  }
  return role;
}

export function assertRoleManageable(
  guild: Guild,
  role: Role,
  botMember: GuildMember,
  actionLabel: string
): void {
  if (role.managed) {
    throw new Error(
      `Cannot ${actionLabel} role "${role.name}" (${role.id}): it is managed by an integration or bot.`
    );
  }

  if (role.id === guild.id) {
    throw new Error(
      `Cannot ${actionLabel} the @everyone role (${role.id}).`
    );
  }

  if (guild.ownerId !== botMember.id) {
    const botHighest = botMember.roles.highest;
    if (role.position >= botHighest.position || !role.editable) {
      throw new Error(
        `Cannot ${actionLabel} role "${role.name}" (${role.id}, position ${role.position}): it is at or above the bot's highest role "${botHighest.name}" (position ${botHighest.position}).`
      );
    }
  }
}

export function assertPositionAllowed(
  guild: Guild,
  position: number,
  botMember: GuildMember
): void {
  if (guild.ownerId === botMember.id) {
    return;
  }

  const botHighest = botMember.roles.highest;
  if (position >= botHighest.position) {
    throw new Error(
      `Cannot set role position to ${position}: must be strictly below the bot's highest role "${botHighest.name}" (position ${botHighest.position}).`
    );
  }
}

export function parsePermissionNames(names: string[]): PermissionsString[] {
  const invalid: string[] = [];
  const valid: PermissionsString[] = [];

  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(PermissionFlagsBits, name)) {
      valid.push(name as PermissionsString);
    } else {
      invalid.push(name);
    }
  }

  if (invalid.length > 0) {
    const sample = Object.keys(PermissionFlagsBits).slice(0, 15).join(", ");
    throw new Error(
      `Invalid permission flag name(s): ${invalid.join(
        ", "
      )}. Use exact case-sensitive Discord.js PermissionFlagsBits names (e.g., ${sample}, ...).`
    );
  }

  return valid;
}

export function parsePermissionBits(names: string[]): bigint[] {
  return parsePermissionNames(names).map((name) => PermissionFlagsBits[name]);
}

export function formatPermissionOverwrites(
  channel: GuildChannel,
  guild: Guild
): Array<{
  targetId: string;
  targetType: "Role" | "Member";
  targetName: string | null;
  allow: string[];
  deny: string[];
}> {
  return Array.from(channel.permissionOverwrites.cache.values()).map((ow) => {
    const isRole = ow.type === OverwriteType.Role;
    const roleName = isRole
      ? ow.id === guild.id
        ? "@everyone"
        : guild.roles.cache.get(ow.id)?.name ?? null
      : null;

    return {
      targetId: ow.id,
      targetType: isRole ? "Role" : "Member",
      targetName: roleName,
      allow: ow.allow.toArray(),
      deny: ow.deny.toArray(),
    };
  });
}

export function parseHexColor(color: string | null): number | undefined {
  if (color === null) {
    return 0;
  }
  const normalized = color.trim();
  const match = /^#?([0-9a-fA-F]{6})$/.exec(normalized);
  if (!match) {
    throw new Error(
      `Invalid hex color "${color}". Expected format "#RRGGBB" (e.g., "#5865F2") or null to reset.`
    );
  }
  return parseInt(match[1], 16);
}
