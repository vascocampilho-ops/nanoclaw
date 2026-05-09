/**
 * Discord channel adapter (v2) — uses Chat SDK bridge.
 * Self-registers on import.
 */
import { createDiscordAdapter } from '@chat-adapter/discord';

import { readEnvFile } from '../env.js';
import { log } from '../log.js';
import { createChatSdkBridge, type ReplyContext } from './chat-sdk-bridge.js';
import { registerChannelAdapter } from './channel-registry.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractReplyContext(raw: Record<string, any>): ReplyContext | null {
  if (!raw.referenced_message) return null;
  const reply = raw.referenced_message;
  return {
    text: reply.content || '',
    sender: reply.author?.global_name || reply.author?.username || 'Unknown',
  };
}

/**
 * Discover role IDs assigned to the bot across every guild it's in. Discord's
 * mention-detection only matches the bot's user-id mentions out of the box;
 * any role assigned to the bot (often auto-created with the same name as the
 * bot) is functionally addressed to the bot but counted as a role mention,
 * not a user mention. Pre-loading these into mentionRoleIds makes either form
 * wake the bot.
 */
async function discoverBotRoleIds(botToken: string, applicationId: string): Promise<string[]> {
  const auth = { Authorization: `Bot ${botToken}` };
  const guildsRes = await fetch('https://discord.com/api/v10/users/@me/guilds', { headers: auth });
  if (!guildsRes.ok) {
    log.warn('Discord: failed to list guilds for role discovery', { status: guildsRes.status });
    return [];
  }
  const guilds = (await guildsRes.json()) as Array<{ id: string }>;
  const roleIds = new Set<string>();
  for (const guild of guilds) {
    const memberRes = await fetch(`https://discord.com/api/v10/guilds/${guild.id}/members/${applicationId}`, {
      headers: auth,
    });
    if (!memberRes.ok) {
      log.warn('Discord: failed to fetch bot member info', { guildId: guild.id, status: memberRes.status });
      continue;
    }
    const member = (await memberRes.json()) as { roles?: string[] };
    for (const r of member.roles ?? []) roleIds.add(r);
  }
  return [...roleIds];
}

registerChannelAdapter('discord', {
  factory: async () => {
    const env = readEnvFile(['DISCORD_BOT_TOKEN', 'DISCORD_PUBLIC_KEY', 'DISCORD_APPLICATION_ID']);
    if (!env.DISCORD_BOT_TOKEN) return null;

    let mentionRoleIds: string[] = [];
    if (env.DISCORD_APPLICATION_ID) {
      try {
        mentionRoleIds = await discoverBotRoleIds(env.DISCORD_BOT_TOKEN, env.DISCORD_APPLICATION_ID);
        log.info('Discord: discovered bot role IDs for mention detection', {
          count: mentionRoleIds.length,
          roleIds: mentionRoleIds,
        });
      } catch (err) {
        log.warn('Discord: role discovery failed — role-mentions will not wake the bot', { err });
      }
    }

    const discordAdapter = createDiscordAdapter({
      botToken: env.DISCORD_BOT_TOKEN,
      publicKey: env.DISCORD_PUBLIC_KEY,
      applicationId: env.DISCORD_APPLICATION_ID,
      mentionRoleIds,
    });
    return createChatSdkBridge({
      adapter: discordAdapter,
      concurrency: 'concurrent',
      botToken: env.DISCORD_BOT_TOKEN,
      extractReplyContext,
      supportsThreads: true,
      maxTextLength: 2000,
    });
  },
});
