import { Client, GatewayIntentBits, Events } from 'discord.js';
import { getState } from './store.js';
import { apiBase } from './discord.js';

let client = null;

let status = {
  state: 'disconnected',
  user: null,
  readyAt: null,
  guildCount: 0,
  error: null,
};

export function getBotStatus() {
  return { ...status };
}

/**
 * discord.js builds `${api}/v${version}${route}`, so apiBase()'s trailing /vNN must be split out
 * (passing 'https://discord.com/api/v10' as api produced /api/v10/v10/users/@me -> 404 on login).
 */
export function restOptions() {
  const base = apiBase();
  const match = base.match(/^(.*)\/v(\d+)$/);
  return match ? { api: match[1], version: match[2] } : { api: base, version: '10' };
}

const PLACEHOLDER = /\{(user|username|displayname|server|membercount)\}/g;

/** Fills {user}, {username}, {displayname}, {server}, {membercount} in a command response. */
export function renderResponse(template, ctx = {}) {
  return String(template ?? '').replace(PLACEHOLDER, (_match, key) => {
    const value = ctx[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

async function handleInteraction(interaction) {
  if (!interaction.isChatInputCommand()) return;
  const commands = getState().commands.filter((c) => c.enabled && c.name === interaction.commandName);
  if (!commands.length) return;

  const cmd =
    commands.find((c) => c.guildId && c.guildId === interaction.guildId) ||
    commands.find((c) => !c.guildId);
  if (!cmd) return;

  const member = interaction.member;
  const content = renderResponse(cmd.response, {
    user: `<@${interaction.user.id}>`,
    username: interaction.user.username,
    displayname: member?.displayName || interaction.user.globalName || interaction.user.username,
    server: interaction.guild?.name || 'this server',
    membercount: interaction.guild?.memberCount ?? '',
  });

  try {
    await interaction.reply({
      content: content.slice(0, 2000) || '…',
      ephemeral: Boolean(cmd.ephemeral),
    });
  } catch (err) {
    console.error('Failed to answer slash command:', err.message);
  }
}

export async function connectBot() {
  const cfg = getState().config;
  const token = (cfg.botToken || '').trim().replace(/^(Bot|Bearer)\s+/i, '');
  if (!token) throw new Error('No bot token saved yet. Paste it in Settings first.');

  await disconnectBot();
  status = { state: 'connecting', user: null, readyAt: null, guildCount: 0, error: null };

  const c = new Client({
    intents: [GatewayIntentBits.Guilds],
    rest: restOptions(),
  });

  c.on(Events.Error, (err) => {
    status.error = err?.message || String(err);
  });
  c.on(Events.InteractionCreate, handleInteraction);

  try {
    // Pass an explicit prefix: Client.login() strips /^(Bot|Bearer)\s*/i, which would otherwise eat a token starting with "bot".
    await c.login(`Bot ${token}`);
  } catch (err) {
    try {
      await c.destroy();
    } catch {
      /* ignore */
    }
    status = { state: 'error', user: null, readyAt: null, guildCount: 0, error: err.message };
    client = null;
    throw new Error(`Bot login failed: ${err.message}`);
  }

  client = c;
  status = {
    state: 'connected',
    user: {
      id: c.user.id,
      username: c.user.username,
      tag: c.user.tag || c.user.username,
      avatar: c.user.avatar,
    },
    readyAt: new Date().toISOString(),
    guildCount: c.guilds?.cache?.size ?? 0,
    error: null,
  };
  return getBotStatus();
}

export async function disconnectBot() {
  const existing = client;
  client = null;
  if (existing) {
    try {
      await existing.destroy();
    } catch {
      /* ignore */
    }
  }
  status = { state: 'disconnected', user: null, readyAt: null, guildCount: 0, error: null };
}
