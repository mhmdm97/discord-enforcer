import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ChannelType,
  GuildChannelCreateOptions,
  GuildChannelEditOptions,
  GuildDefaultMessageNotifications,
  OverwriteType,
  PermissionFlagsBits,
  PermissionOverwriteOptions,
  PermissionsString,
} from "discord.js";
import { z } from "zod";
import {
  CHANNEL_TYPE_MAP,
  FriendlyChannelType,
  assertPositionAllowed,
  assertRoleManageable,
  formatPermissionOverwrites,
  getBotMember,
  getChannelTypeName,
  getEditableGuildChannel,
  getGuild,
  getGuildChannel,
  getGuildRole,
  isNonThreadGuildChannel,
  parseHexColor,
  parsePermissionBits,
  parsePermissionNames,
  shutdownDiscord,
  startDiscordLogin,
} from "./discord.js";
import {
  composeBobMessage,
  getBobMemory,
  getBobStatus,
  releaseBob,
  syncBobMemory,
  takeoverBob,
} from "./bob-worker.js";
import { loadEnv } from "./env.js";

loadEnv();

// Kick off Discord login in the background so MCP initialize/tools/list are never blocked.
startDiscordLogin().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[discord-enforcer] Initial Discord login error: ${message}`);
});

const server = new McpServer({
  name: "discord-enforcer",
  version: "1.0.0",
});

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

function ok(data: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

function fail(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text", text: `Error: ${message}` }],
  };
}

async function runTool(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(err);
  }
}

const channelTypeEnum = z.enum([
  "text",
  "voice",
  "category",
  "announcement",
  "stage",
  "forum",
]);

// 1. list_channels
server.registerTool(
  "list_channels",
  {
    description:
      "List categories and channels in the configured Discord guild, sorted by position.",
    inputSchema: {
      type: z
        .enum([
          "all",
          "category",
          "text",
          "voice",
          "announcement",
          "stage",
          "forum",
        ])
        .optional()
        .describe("Optional channel type filter (default: 'all')."),
      includeOverwrites: z
        .boolean()
        .optional()
        .describe("Include permission overwrites for each channel (default: false)."),
    },
  },
  async ({ type = "all", includeOverwrites = false }) =>
    runTool(async () => {
      const guild = await getGuild();
      await guild.roles.fetch();
      const channels = await guild.channels.fetch();

      const targetType =
        type === "all" ? null : CHANNEL_TYPE_MAP[type as FriendlyChannelType];

      const items = Array.from(channels.values())
        .filter((ch): ch is NonNullable<typeof ch> => ch !== null)
        .filter((ch) => (targetType === null ? true : ch.type === targetType))
        .map((ch) => {
          const parent = ch.parentId ? channels.get(ch.parentId) : null;
          const base: Record<string, unknown> = {
            id: ch.id,
            name: ch.name,
            type: getChannelTypeName(ch.type),
            parentId: ch.parentId ?? null,
            parentName: parent?.name ?? null,
            position: isNonThreadGuildChannel(ch) ? ch.position : null,
            topic: "topic" in ch ? ch.topic ?? null : null,
            nsfw: "nsfw" in ch ? Boolean(ch.nsfw) : false,
          };
          if (includeOverwrites && isNonThreadGuildChannel(ch)) {
            base.overwrites = formatPermissionOverwrites(ch, guild);
          }
          return base;
        })
        .sort((a, b) => {
          const posA = typeof a.position === "number" ? a.position : Number.MAX_SAFE_INTEGER;
          const posB = typeof b.position === "number" ? b.position : Number.MAX_SAFE_INTEGER;
          if (posA !== posB) return posA - posB;
          return String(a.name).localeCompare(String(b.name));
        });

      return {
        guild: {
          id: guild.id,
          name: guild.name,
        },
        count: items.length,
        channels: items,
      };
    })
);

// 2. list_roles
server.registerTool(
  "list_roles",
  {
    description:
      "List all roles in the configured Discord guild sorted by position descending, including the bot's highest role for hierarchy awareness.",
    inputSchema: {},
  },
  async () =>
    runTool(async () => {
      const guild = await getGuild();
      const [roles, botMember] = await Promise.all([
        guild.roles.fetch(),
        getBotMember(guild),
      ]);

      const sortedRoles = Array.from(roles.values())
        .sort((a, b) => b.position - a.position)
        .map((role) => ({
          id: role.id,
          name: role.name,
          position: role.position,
          color: role.hexColor,
          hoist: role.hoist,
          mentionable: role.mentionable,
          managed: role.managed,
          editable: role.editable,
          permissions: role.permissions.toArray(),
        }));

      const botHighest = botMember.roles.highest;

      return {
        guild: {
          id: guild.id,
          name: guild.name,
        },
        botHighestRole: {
          id: botHighest.id,
          name: botHighest.name,
          position: botHighest.position,
        },
        count: sortedRoles.length,
        roles: sortedRoles,
      };
    })
);

// 3. create_channel
server.registerTool(
  "create_channel",
  {
    description:
      "Create a new channel or category in the configured Discord guild.",
    inputSchema: {
      name: z.string().min(1).max(100).describe("Name of the channel or category."),
      type: channelTypeEnum.describe("Channel type to create."),
      parentId: z
        .string()
        .optional()
        .describe("Parent category ID (not applicable when type is 'category')."),
      topic: z.string().max(1024).optional().describe("Channel topic (text/announcement/forum)."),
      position: z.number().int().min(0).optional().describe("Sort position."),
      nsfw: z.boolean().optional().describe("Whether the channel is NSFW."),
      rateLimitPerUser: z
        .number()
        .int()
        .min(0)
        .max(21600)
        .optional()
        .describe("Slowmode delay in seconds (0-21600)."),
      bitrate: z
        .number()
        .int()
        .min(8000)
        .optional()
        .describe("Voice/stage bitrate in bits per second."),
      userLimit: z
        .number()
        .int()
        .min(0)
        .max(99)
        .optional()
        .describe("Voice/stage max users (0 = unlimited)."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({
    name,
    type,
    parentId,
    topic,
    position,
    nsfw,
    rateLimitPerUser,
    bitrate,
    userLimit,
    reason,
  }) =>
    runTool(async () => {
      const guild = await getGuild();
      const discordType = CHANNEL_TYPE_MAP[type];

      if (parentId && discordType === ChannelType.GuildCategory) {
        throw new Error("A category cannot have a parentId.");
      }

      if (parentId) {
        const parent = await getEditableGuildChannel(guild, parentId);
        if (parent.type !== ChannelType.GuildCategory) {
          throw new Error(
            `parentId ${parentId} ("${parent.name}") is not a category.`
          );
        }
      }

      const options: GuildChannelCreateOptions = {
        name,
        type: discordType as GuildChannelCreateOptions["type"],
        ...(parentId !== undefined ? { parent: parentId } : {}),
        ...(topic !== undefined ? { topic } : {}),
        ...(position !== undefined ? { position } : {}),
        ...(nsfw !== undefined ? { nsfw } : {}),
        ...(rateLimitPerUser !== undefined ? { rateLimitPerUser } : {}),
        ...(bitrate !== undefined ? { bitrate } : {}),
        ...(userLimit !== undefined ? { userLimit } : {}),
        ...(reason !== undefined ? { reason } : {}),
      };

      const created = await guild.channels.create(options);

      return {
        id: created.id,
        name: created.name,
        type: getChannelTypeName(created.type),
        parentId: created.parentId ?? null,
        position: created.position,
        topic: "topic" in created ? created.topic ?? null : null,
        nsfw: "nsfw" in created ? Boolean(created.nsfw) : false,
      };
    })
);

// 4. edit_channel
server.registerTool(
  "edit_channel",
  {
    description:
      "Edit an existing channel or category in the configured Discord guild.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the channel or category to edit."),
      name: z.string().min(1).max(100).optional().describe("New name."),
      parentId: z
        .string()
        .nullable()
        .optional()
        .describe("New parent category ID, or null to move out of any category."),
      topic: z
        .string()
        .max(1024)
        .nullable()
        .optional()
        .describe("New topic, or null to clear."),
      position: z.number().int().min(0).optional().describe("New sort position."),
      nsfw: z.boolean().optional().describe("Whether the channel is NSFW."),
      rateLimitPerUser: z
        .number()
        .int()
        .min(0)
        .max(21600)
        .optional()
        .describe("Slowmode delay in seconds (0-21600)."),
      bitrate: z.number().int().min(8000).optional().describe("Voice/stage bitrate."),
      userLimit: z
        .number()
        .int()
        .min(0)
        .max(99)
        .optional()
        .describe("Voice/stage max users (0 = unlimited)."),
      lockPermissions: z
        .boolean()
        .optional()
        .describe("Sync permissions with the parent category."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({
    channelId,
    name,
    parentId,
    topic,
    position,
    nsfw,
    rateLimitPerUser,
    bitrate,
    userLimit,
    lockPermissions,
    reason,
  }) =>
    runTool(async () => {
      const guild = await getGuild();
      const channel = await getEditableGuildChannel(guild, channelId);

      if (parentId) {
        const parent = await getEditableGuildChannel(guild, parentId);
        if (parent.type !== ChannelType.GuildCategory) {
          throw new Error(
            `parentId ${parentId} ("${parent.name}") is not a category.`
          );
        }
      }

      const editOptions: GuildChannelEditOptions = {
        ...(name !== undefined ? { name } : {}),
        ...(parentId !== undefined ? { parent: parentId } : {}),
        ...(topic !== undefined ? { topic } : {}),
        ...(position !== undefined ? { position } : {}),
        ...(nsfw !== undefined ? { nsfw } : {}),
        ...(rateLimitPerUser !== undefined ? { rateLimitPerUser } : {}),
        ...(bitrate !== undefined ? { bitrate } : {}),
        ...(userLimit !== undefined ? { userLimit } : {}),
        ...(lockPermissions !== undefined ? { lockPermissions } : {}),
        ...(reason !== undefined ? { reason } : {}),
      };

      const updated = await channel.edit(editOptions);

      return {
        id: updated.id,
        name: updated.name,
        type: getChannelTypeName(updated.type),
        parentId: updated.parentId ?? null,
        position: updated.position,
        topic: "topic" in updated ? updated.topic ?? null : null,
        nsfw: "nsfw" in updated ? Boolean(updated.nsfw) : false,
      };
    })
);

// 5. delete_channel
server.registerTool(
  "delete_channel",
  {
    description:
      "Delete a channel or category in the configured Discord guild.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the channel or category to delete."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({ channelId, reason }) =>
    runTool(async () => {
      const guild = await getGuild();
      const channel = await getGuildChannel(guild, channelId);
      const snapshot = {
        id: channel.id,
        name: channel.name,
        type: getChannelTypeName(channel.type),
      };
      await channel.delete(reason);
      return { deleted: true, channel: snapshot };
    })
);

// 6. create_role
server.registerTool(
  "create_role",
  {
    description:
      "Create a new role in the configured Discord guild, respecting bot role hierarchy.",
    inputSchema: {
      name: z.string().min(1).max(100).describe("Name of the new role."),
      color: z
        .string()
        .nullable()
        .optional()
        .describe('Hex color string like "#5865F2", or null for default.'),
      hoist: z
        .boolean()
        .optional()
        .describe("Whether to display role members separately in the sidebar."),
      mentionable: z
        .boolean()
        .optional()
        .describe("Whether anyone can @mention this role."),
      permissions: z
        .array(z.string())
        .optional()
        .describe("Array of Discord.js PermissionFlagsBits names (e.g., ['SendMessages', 'ViewChannel'])."),
      position: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Role position (must be strictly below bot's highest role)."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({ name, color, hoist, mentionable, permissions, position, reason }) =>
    runTool(async () => {
      const guild = await getGuild();
      const botMember = await getBotMember(guild);

      if (position !== undefined) {
        assertPositionAllowed(guild, position, botMember);
      }

      const parsedColor = color !== undefined ? parseHexColor(color) : undefined;
      const parsedPermissions =
        permissions !== undefined ? parsePermissionBits(permissions) : undefined;

      const created = await guild.roles.create({
        name,
        ...(parsedColor !== undefined ? { color: parsedColor } : {}),
        ...(hoist !== undefined ? { hoist } : {}),
        ...(mentionable !== undefined ? { mentionable } : {}),
        ...(parsedPermissions !== undefined ? { permissions: parsedPermissions } : {}),
        ...(position !== undefined ? { position } : {}),
        ...(reason !== undefined ? { reason } : {}),
      });

      return {
        id: created.id,
        name: created.name,
        position: created.position,
        color: created.hexColor,
        hoist: created.hoist,
        mentionable: created.mentionable,
        permissions: created.permissions.toArray(),
      };
    })
);

// 7. edit_role
server.registerTool(
  "edit_role",
  {
    description:
      "Edit an existing role in the configured Discord guild, enforcing role hierarchy. For @everyone, only permissions (and mentionable) can be edited.",
    inputSchema: {
      roleId: z.string().min(1).describe("ID of the role to edit."),
      name: z.string().min(1).max(100).optional().describe("New role name."),
      color: z
        .string()
        .nullable()
        .optional()
        .describe('Hex color string like "#5865F2", or null to reset.'),
      hoist: z.boolean().optional().describe("Display separately in member list."),
      mentionable: z.boolean().optional().describe("Allow anyone to @mention this role."),
      permissions: z
        .array(z.string())
        .optional()
        .describe("Replaces role permissions with these PermissionFlagsBits names."),
      position: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("New role position (strictly below bot's highest role)."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({
    roleId,
    name,
    color,
    hoist,
    mentionable,
    permissions,
    position,
    reason,
  }) =>
    runTool(async () => {
      const guild = await getGuild();
      const [role, botMember] = await Promise.all([
        getGuildRole(guild, roleId),
        getBotMember(guild),
      ]);

      const isEveryone = role.id === guild.id;

      if (isEveryone) {
        if (
          guild.ownerId !== botMember.id &&
          !botMember.permissions.has(PermissionFlagsBits.ManageRoles)
        ) {
          throw new Error(
            "Bot lacks the ManageRoles permission required to edit @everyone."
          );
        }
        if (name !== undefined || position !== undefined || hoist !== undefined || color !== undefined) {
          throw new Error(
            "Cannot change name, color, hoist, or position of the @everyone role."
          );
        }
      } else {
        assertRoleManageable(guild, role, botMember, "edit");
        if (position !== undefined) {
          assertPositionAllowed(guild, position, botMember);
        }
      }

      const parsedColor = color !== undefined ? parseHexColor(color) : undefined;
      const parsedPermissions =
        permissions !== undefined ? parsePermissionBits(permissions) : undefined;

      const updated = await role.edit({
        ...(name !== undefined ? { name } : {}),
        ...(parsedColor !== undefined ? { color: parsedColor } : {}),
        ...(hoist !== undefined ? { hoist } : {}),
        ...(mentionable !== undefined ? { mentionable } : {}),
        ...(parsedPermissions !== undefined ? { permissions: parsedPermissions } : {}),
        ...(position !== undefined ? { position } : {}),
        ...(reason !== undefined ? { reason } : {}),
      });

      return {
        id: updated.id,
        name: updated.name,
        position: updated.position,
        color: updated.hexColor,
        hoist: updated.hoist,
        mentionable: updated.mentionable,
        permissions: updated.permissions.toArray(),
      };
    })
);

// 8. delete_role
server.registerTool(
  "delete_role",
  {
    description:
      "Delete a role from the configured Discord guild, respecting bot role hierarchy.",
    inputSchema: {
      roleId: z.string().min(1).describe("ID of the role to delete."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({ roleId, reason }) =>
    runTool(async () => {
      const guild = await getGuild();
      const [role, botMember] = await Promise.all([
        getGuildRole(guild, roleId),
        getBotMember(guild),
      ]);

      assertRoleManageable(guild, role, botMember, "delete");

      const snapshot = {
        id: role.id,
        name: role.name,
        position: role.position,
      };
      await role.delete(reason);
      return { deleted: true, role: snapshot };
    })
);

// 9. manage_member_role
server.registerTool(
  "manage_member_role",
  {
    description:
      "Assign or remove a role for a guild member, respecting bot role hierarchy.",
    inputSchema: {
      userId: z.string().min(1).describe("Discord user ID of the guild member."),
      roleId: z.string().min(1).describe("Role ID to add or remove."),
      action: z.enum(["add", "remove"]).describe("Whether to add or remove the role."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({ userId, roleId, action, reason }) =>
    runTool(async () => {
      const guild = await getGuild();
      const [role, botMember, member] = await Promise.all([
        getGuildRole(guild, roleId),
        getBotMember(guild),
        guild.members.fetch(userId),
      ]);

      assertRoleManageable(
        guild,
        role,
        botMember,
        action === "add" ? "assign" : "remove"
      );

      if (action === "add") {
        await member.roles.add(role, reason);
      } else {
        await member.roles.remove(role, reason);
      }

      return {
        action,
        userId: member.id,
        username: member.user.username,
        roleId: role.id,
        roleName: role.name,
      };
    })
);

// 10. read_messages
server.registerTool(
  "read_messages",
  {
    description:
      "Read recent messages from a text-based channel in the configured Discord guild.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the text-based channel."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Number of messages to fetch (1-100, default: 20)."),
      before: z.string().optional().describe("Fetch messages before this message ID."),
      after: z.string().optional().describe("Fetch messages after this message ID."),
      around: z.string().optional().describe("Fetch messages around this message ID."),
    },
  },
  async ({ channelId, limit = 20, before, after, around }) =>
    runTool(async () => {
      const guild = await getGuild();
      const channel = await getGuildChannel(guild, channelId);

      if (!channel.isTextBased()) {
        throw new Error(
          `Channel ${channelId} (${getChannelTypeName(
            channel.type
          )}) is not text-based.`
        );
      }

      const fetched = await channel.messages.fetch({
        limit,
        ...(before !== undefined ? { before } : {}),
        ...(after !== undefined ? { after } : {}),
        ...(around !== undefined ? { around } : {}),
      });

      const messages = Array.from(fetched.values()).map((msg) => ({
        id: msg.id,
        author: {
          id: msg.author.id,
          username: msg.author.username,
          bot: msg.author.bot,
        },
        content: msg.content,
        createdAt: msg.createdAt.toISOString(),
        editedAt: msg.editedAt ? msg.editedAt.toISOString() : null,
        attachments: Array.from(msg.attachments.values()).map((att) => ({
          id: att.id,
          name: att.name,
          url: att.url,
        })),
        embedCount: msg.embeds.length,
        replyToMessageId: msg.reference?.messageId ?? null,
      }));

      return {
        channelId: channel.id,
        channelName: channel.name,
        count: messages.length,
        messages,
      };
    })
);

// 11. send_message
server.registerTool(
  "send_message",
  {
    description:
      "Send a message to a text-based channel in the configured Discord guild.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the text-based channel."),
      content: z.string().min(1).max(2000).describe("Message content (max 2000 chars)."),
      replyToMessageId: z
        .string()
        .optional()
        .describe("Optional message ID to reply to."),
    },
  },
  async ({ channelId, content, replyToMessageId }) =>
    runTool(async () => {
      const guild = await getGuild();
      const channel = await getGuildChannel(guild, channelId);

      if (!channel.isTextBased()) {
        throw new Error(
          `Channel ${channelId} (${getChannelTypeName(
            channel.type
          )}) is not text-based.`
        );
      }

      const sent = await channel.send({
        content,
        ...(replyToMessageId
          ? { reply: { messageReference: replyToMessageId } }
          : {}),
      });

      return {
        id: sent.id,
        channelId: sent.channelId,
        content: sent.content,
        createdAt: sent.createdAt.toISOString(),
        url: sent.url,
      };
    })
);

// 12. edit_message
server.registerTool(
  "edit_message",
  {
    description:
      "Edit a message previously sent by the bot in the configured Discord guild.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the channel containing the message."),
      messageId: z.string().min(1).describe("ID of the message to edit."),
      content: z.string().min(1).max(2000).describe("Updated message content."),
    },
  },
  async ({ channelId, messageId, content }) =>
    runTool(async () => {
      const guild = await getGuild();
      const channel = await getGuildChannel(guild, channelId);

      if (!channel.isTextBased()) {
        throw new Error(
          `Channel ${channelId} (${getChannelTypeName(
            channel.type
          )}) is not text-based.`
        );
      }

      const message = await channel.messages.fetch(messageId);
      if (!message.editable) {
        throw new Error(
          `Message ${messageId} cannot be edited (bots can only edit their own messages).`
        );
      }

      const updated = await message.edit(content);
      return {
        id: updated.id,
        channelId: updated.channelId,
        content: updated.content,
        editedAt: updated.editedAt ? updated.editedAt.toISOString() : null,
      };
    })
);

// 13. delete_message
server.registerTool(
  "delete_message",
  {
    description: "Delete a message from a text-based channel in the configured Discord guild.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the channel containing the message."),
      messageId: z.string().min(1).describe("ID of the message to delete."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({ channelId, messageId, reason }) =>
    runTool(async () => {
      const guild = await getGuild();
      const channel = await getGuildChannel(guild, channelId);

      if (!channel.isTextBased()) {
        throw new Error(
          `Channel ${channelId} (${getChannelTypeName(
            channel.type
          )}) is not text-based.`
        );
      }

      const message = await channel.messages.fetch(messageId);
      if (!message.deletable) {
        throw new Error(
          `Message ${messageId} cannot be deleted by this bot (check ManageMessages permission).`
        );
      }

      await message.delete();
      return {
        deleted: true,
        channelId,
        messageId,
        ...(reason ? { reason } : {}),
      };
    })
);

// 14. get_channel_permissions
server.registerTool(
  "get_channel_permissions",
  {
    description:
      "List all permission overwrites configured on a channel or category.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the channel or category."),
    },
  },
  async ({ channelId }) =>
    runTool(async () => {
      const guild = await getGuild();
      await guild.roles.fetch();
      const channel = await getEditableGuildChannel(guild, channelId);

      return {
        channelId: channel.id,
        channelName: channel.name,
        type: getChannelTypeName(channel.type),
        overwrites: formatPermissionOverwrites(channel, guild),
      };
    })
);

// 15. set_channel_permission_overwrite
server.registerTool(
  "set_channel_permission_overwrite",
  {
    description:
      "Create or update a permission overwrite for a role, member, or '@everyone' on a channel or category.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the channel or category."),
      targetId: z
        .string()
        .min(1)
        .describe("Role ID, member user ID, or '@everyone'."),
      targetType: z
        .enum(["role", "member"])
        .optional()
        .describe("Optional explicit target type (recommended for IDs not cached)."),
      allow: z
        .array(z.string())
        .optional()
        .describe("PermissionFlagsBits names to allow (set to true)."),
      deny: z
        .array(z.string())
        .optional()
        .describe("PermissionFlagsBits names to deny (set to false)."),
      clear: z
        .array(z.string())
        .optional()
        .describe("PermissionFlagsBits names to clear/inherit (set to null)."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({
    channelId,
    targetId,
    targetType,
    allow = [],
    deny = [],
    clear = [],
    reason,
  }) =>
    runTool(async () => {
      const guild = await getGuild();
      await guild.roles.fetch();
      const channel = await getEditableGuildChannel(guild, channelId);

      const resolvedTargetId = targetId === "@everyone" ? guild.id : targetId;
      const allowNames = parsePermissionNames(allow);
      const denyNames = parsePermissionNames(deny);
      const clearNames = parsePermissionNames(clear);

      if (
        allowNames.length === 0 &&
        denyNames.length === 0 &&
        clearNames.length === 0
      ) {
        throw new Error(
          "Specify at least one permission name in allow, deny, or clear."
        );
      }

      const updates: PermissionOverwriteOptions = {};
      for (const perm of allowNames) {
        updates[perm as PermissionsString] = true;
      }
      for (const perm of denyNames) {
        updates[perm as PermissionsString] = false;
      }
      for (const perm of clearNames) {
        updates[perm as PermissionsString] = null;
      }

      const overwriteType =
        targetId === "@everyone"
          ? OverwriteType.Role
          : targetType === "role"
          ? OverwriteType.Role
          : targetType === "member"
          ? OverwriteType.Member
          : undefined;

      await channel.permissionOverwrites.edit(resolvedTargetId, updates, {
        ...(reason !== undefined ? { reason } : {}),
        ...(overwriteType !== undefined ? { type: overwriteType } : {}),
      });

      const refreshed = await getEditableGuildChannel(guild, channelId);
      const current = refreshed.permissionOverwrites.cache.get(resolvedTargetId);

      return {
        channelId: refreshed.id,
        channelName: refreshed.name,
        targetId: resolvedTargetId,
        targetType: current
          ? current.type === OverwriteType.Role
            ? "Role"
            : "Member"
          : overwriteType === OverwriteType.Role
          ? "Role"
          : overwriteType === OverwriteType.Member
          ? "Member"
          : "Unknown",
        allow: current ? current.allow.toArray() : [],
        deny: current ? current.deny.toArray() : [],
      };
    })
);

// 16. delete_channel_permission_overwrite
server.registerTool(
  "delete_channel_permission_overwrite",
  {
    description:
      "Remove a permission overwrite for a role, member, or '@everyone' from a channel or category.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the channel or category."),
      targetId: z
        .string()
        .min(1)
        .describe("Role ID, member user ID, or '@everyone'."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({ channelId, targetId, reason }) =>
    runTool(async () => {
      const guild = await getGuild();
      const channel = await getEditableGuildChannel(guild, channelId);
      const resolvedTargetId = targetId === "@everyone" ? guild.id : targetId;

      await channel.permissionOverwrites.delete(resolvedTargetId, reason);

      return {
        deleted: true,
        channelId: channel.id,
        channelName: channel.name,
        targetId: resolvedTargetId,
      };
    })
);

// 17. pin_message
server.registerTool(
  "pin_message",
  {
    description:
      "Pin or unpin a message in a text-based channel in the configured Discord guild.",
    inputSchema: {
      channelId: z.string().min(1).describe("ID of the channel containing the message."),
      messageId: z.string().min(1).describe("ID of the message to pin or unpin."),
      unpin: z
        .boolean()
        .optional()
        .describe("Set to true to unpin the message (default: false)."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({ channelId, messageId, unpin = false, reason }) =>
    runTool(async () => {
      const guild = await getGuild();
      const channel = await getGuildChannel(guild, channelId);

      if (!channel.isTextBased()) {
        throw new Error(
          `Channel ${channelId} (${getChannelTypeName(
            channel.type
          )}) is not text-based.`
        );
      }

      const message = await channel.messages.fetch(messageId);
      if (unpin) {
        await message.unpin(reason);
      } else {
        await message.pin(reason);
      }

      return {
        pinned: !unpin,
        channelId: channel.id,
        messageId: message.id,
      };
    })
);

// 18. edit_guild_settings
server.registerTool(
  "edit_guild_settings",
  {
    description:
      "Update guild-level settings (AFK channel, AFK timeout, default message notifications).",
    inputSchema: {
      afkChannelId: z
        .string()
        .nullable()
        .optional()
        .describe("Voice channel ID for AFK moves, or null to clear."),
      afkTimeout: z
        .union([
          z.literal(60),
          z.literal(300),
          z.literal(900),
          z.literal(1800),
          z.literal(3600),
        ])
        .optional()
        .describe("AFK timeout in seconds (60, 300, 900, 1800, or 3600)."),
      defaultMessageNotifications: z
        .enum(["all_messages", "only_mentions"])
        .optional()
        .describe("Default notification level for new members."),
      reason: z.string().optional().describe("Audit log reason."),
    },
  },
  async ({ afkChannelId, afkTimeout, defaultMessageNotifications, reason }) =>
    runTool(async () => {
      const guild = await getGuild();

      const notifValue =
        defaultMessageNotifications === "all_messages"
          ? GuildDefaultMessageNotifications.AllMessages
          : defaultMessageNotifications === "only_mentions"
          ? GuildDefaultMessageNotifications.OnlyMentions
          : undefined;

      const updated = await guild.edit({
        ...(afkChannelId !== undefined ? { afkChannel: afkChannelId } : {}),
        ...(afkTimeout !== undefined ? { afkTimeout } : {}),
        ...(notifValue !== undefined
          ? { defaultMessageNotifications: notifValue }
          : {}),
        ...(reason !== undefined ? { reason } : {}),
      });

      return {
        guildId: updated.id,
        name: updated.name,
        afkChannelId: updated.afkChannelId ?? null,
        afkTimeout: updated.afkTimeout,
        defaultMessageNotifications:
          updated.defaultMessageNotifications ===
          GuildDefaultMessageNotifications.OnlyMentions
            ? "only_mentions"
            : "all_messages",
      };
    })
);

// 19. bob_status
server.registerTool(
  "bob_status",
  {
    description:
      "Get the live hosted Enforcer Bob Worker status, evolution stage, interaction count, model, and takeover state.",
    inputSchema: {},
  },
  async () => runTool(async () => getBobStatus())
);

// 20. bob_get_memory
server.registerTool(
  "bob_get_memory",
  {
    description:
      "Fetch Enforcer Bob's live Cloudflare D1 memory (stage, quirks, lore, member impressions, recent log, watermarks, takeover state).",
    inputSchema: {},
  },
  async () => runTool(async () => getBobMemory())
);

// 21. bob_compose
server.registerTool(
  "bob_compose",
  {
    description:
      "Draft (and optionally send) a message as Enforcer Bob using the exact hosted gemini-helium pipeline and live D1 memory, syncing watermarks and logs when sent.",
    inputSchema: {
      prompt: z
        .string()
        .min(1)
        .describe("Owner directive or situation for Bob to respond to."),
      channelId: z
        .string()
        .optional()
        .describe("Target Discord channel ID (fetches recent context if omitted)."),
      channelName: z
        .string()
        .optional()
        .describe("Optional friendly channel name override."),
      replyToMessageId: z
        .string()
        .optional()
        .describe("Optional Discord message ID to reply to."),
      send: z
        .boolean()
        .optional()
        .describe("If true, posts to Discord and syncs D1 watermark/log (default: false)."),
      incrementInteraction: z
        .boolean()
        .optional()
        .describe("Override whether sending increments total_interactions."),
    },
  },
  async ({
    prompt,
    channelId,
    channelName,
    replyToMessageId,
    send = false,
    incrementInteraction,
  }) =>
    runTool(async () =>
      composeBobMessage({
        prompt,
        channelId,
        channelName,
        replyToMessageId,
        send,
        incrementInteraction,
      })
    )
);

// 22. bob_sync_memory
server.registerTool(
  "bob_sync_memory",
  {
    description:
      "Sync a locally sent message, watermark advance, interaction delta, or memory addition back to Enforcer Bob's live Cloudflare D1 database.",
    inputSchema: {
      channelId: z.string().optional().describe("Channel ID to update watermark for."),
      channelName: z.string().optional().describe("Channel name for logs/watermark."),
      lastHandledMessageId: z
        .string()
        .optional()
        .describe("Newest Discord message ID handled in the channel."),
      interactionsDelta: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Amount to increment total_interactions."),
      logSummary: z
        .string()
        .optional()
        .describe("One-sentence summary to append to interaction_log."),
      memoryUpdate: z
        .object({
          type: z.enum(["quirk", "lore", "impression"]),
          key: z.string().min(1),
          value: z.string().min(1),
          username: z.string().optional(),
        })
        .nullable()
        .optional()
        .describe("Optional earned quirk, lore entry, or member impression."),
    },
  },
  async (input) => runTool(async () => syncBobMemory(input))
);

// 23. bob_takeover
server.registerTool(
  "bob_takeover",
  {
    description:
      "Take over ('hijack') the hosted Enforcer Bob Worker: sets the immediate D1 pause flag and optionally detaches the Cloudflare Cron Trigger (--mode paused) so zero cron runs fire.",
    inputSchema: {
      pauseCron: z
        .boolean()
        .optional()
        .describe("Detach the Cloudflare Cron Trigger completely (default: true)."),
      durationMinutes: z
        .number()
        .positive()
        .nullable()
        .optional()
        .describe("Optional D1 auto-release lease duration in minutes (default: null/indefinite)."),
      pausedBy: z
        .string()
        .optional()
        .describe("Identifier for who holds the takeover (default: 'antigravity-local')."),
    },
  },
  async ({ pauseCron = true, durationMinutes = null, pausedBy }) =>
    runTool(async () =>
      takeoverBob({ pauseCron, durationMinutes, pausedBy })
    )
);

// 24. bob_release
server.registerTool(
  "bob_release",
  {
    description:
      "Release local takeover of Enforcer Bob: optionally syncs final watermarks, clears the D1 pause flag, and re-attaches the Cloudflare * * * * * Cron Trigger.",
    inputSchema: {
      resumeCron: z
        .boolean()
        .optional()
        .describe("Re-attach the Cloudflare Cron Trigger (default: true)."),
      watermarks: z
        .array(
          z.object({
            channelId: z.string().min(1),
            channelName: z.string().min(1),
            lastHandledMessageId: z.string().nullable(),
          })
        )
        .optional()
        .describe("Optional final channel watermarks to sync before resuming."),
    },
  },
  async ({ resumeCron = true, watermarks }) =>
    runTool(async () => releaseBob({ resumeCron, watermarks }))
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[discord-enforcer] MCP server running on stdio");
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    shutdownDiscord()
      .catch(() => {})
      .finally(() => process.exit(0));
  });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[discord-enforcer] Fatal error: ${message}`);
  process.exit(1);
});
