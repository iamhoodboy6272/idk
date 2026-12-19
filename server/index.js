import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getState, save, replaceState, ensureSecrets, encryptSecret, decryptSecret } from './store.js';
import * as auth from './auth.js';
import * as dc from './discord.js';
import * as bot from './bot.js';
import * as ai from './ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, '..', 'dist');

ensureSecrets();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));

/* ------------------------------------------------------------------ helpers */

function baseUrl(req) {
  const cfg = getState().config;
  if (cfg.publicUrl) return cfg.publicUrl.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

function redirectUri(req) {
  const cfg = getState().config;
  if (cfg.redirectUri) return cfg.redirectUri;
  return `${baseUrl(req)}/auth/discord/callback`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function str(value, max = 300) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isSnowflake(value) {
  return typeof value === 'string' && /^\d{1,25}$/.test(value);
}

function publicConfig() {
  const c = getState().config;
  return {
    clientId: c.clientId,
    redirectUri: c.redirectUri,
    publicUrl: c.publicUrl,
    autoStart: c.autoStart,
    panelEnabled: c.panelEnabled,
    panelTitle: c.panelTitle,
    panelMessage: c.panelMessage,
    hasBotToken: Boolean(c.botToken),
    botTokenHint: c.botToken ? `…${c.botToken.slice(-4)}` : '',
    hasClientSecret: Boolean(c.clientSecret),
  };
}

function avatarUrl(user) {
  if (!user) return null;
  if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`;
  return null;
}

function publicVerified(entry) {
  return {
    id: entry.id,
    username: entry.username,
    globalName: entry.globalName || null,
    avatarUrl: entry.avatarUrl || null,
    verifiedAt: entry.verifiedAt || null,
    pushes: Array.isArray(entry.pushes) ? entry.pushes.slice(0, 10) : [],
    tokenExpiresAt: entry.expiresAt || null,
    hasToken: Boolean(entry.accessToken),
  };
}

function upsertVerified(state, user, token) {
  const now = new Date().toISOString();
  let entry = state.verified.find((v) => v.id === user.id);
  const expiresIn = Number(token.expires_in) || 7 * 24 * 3600;
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  if (!entry) {
    entry = { id: user.id, pushes: [], createdAt: now };
    state.verified.push(entry);
  }
  entry.username = user.username;
  entry.globalName = user.global_name || null;
  entry.avatarUrl = avatarUrl(user);
  entry.accessToken = encryptSecret(token.access_token);
  entry.refreshToken = token.refresh_token ? encryptSecret(token.refresh_token) : entry.refreshToken || '';
  entry.scope = token.scope || 'identify guilds.join';
  entry.expiresAt = expiresAt;
  entry.verifiedAt = now;
  return entry;
}

async function ensureAccessToken(entry, forceRefresh = false) {
  const expired = entry.expiresAt ? Date.parse(entry.expiresAt) - 60_000 < Date.now() : false;
  if (forceRefresh || expired) {
    const refreshToken = decryptSecret(entry.refreshToken);
    if (!refreshToken) return '';
    const cfg = getState().config;
    const tok = await dc.refreshOAuthToken({
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      refreshToken,
    });
    entry.accessToken = encryptSecret(tok.access_token);
    if (tok.refresh_token) entry.refreshToken = encryptSecret(tok.refresh_token);
    const expiresIn = Number(tok.expires_in) || 7 * 24 * 3600;
    entry.expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    save();
  }
  return decryptSecret(entry.accessToken);
}

/** Adds a verified member to a guild via the OAuth2 `guilds.join` flow. */
async function pushVerifiedMember(entry, guildId) {
  const cfg = getState().config;
  if (!cfg.botToken) throw new Error('Add your bot token in Settings first.');
  let accessToken = await ensureAccessToken(entry);
  if (!accessToken) throw new Error('This member must verify again: their Discord login expired.');
  try {
    await dc.addGuildMember(cfg.botToken, guildId, entry.id, accessToken);
  } catch (err) {
    if (err.status !== 401) throw err;
    accessToken = await ensureAccessToken(entry, true);
    if (!accessToken) throw new Error('This member must verify again: their Discord login expired.');
    await dc.addGuildMember(cfg.botToken, guildId, entry.id, accessToken);
  }
  const push = { guildId, at: new Date().toISOString(), ok: true };
  entry.pushes = [push, ...(entry.pushes || [])].slice(0, 20);
  return push;
}

/* ---------------------------------------------------------- public API ---- */

const api = express.Router();

api.get('/session', (req, res) => {
  const s = getState();
  res.json({
    initialized: Boolean(s.owner),
    authenticated: auth.isOwner(req),
    panelPath: `/verify/${s.panelToken}`,
  });
});

api.post('/setup', (req, res) => {
  const s = getState();
  if (s.owner) return res.status(409).json({ error: 'This dashboard is already set up. Log in instead.' });
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 8) return res.status(400).json({ error: 'Owner password must be at least 8 characters.' });
  s.owner = { passwordHash: auth.hashPassword(password), createdAt: new Date().toISOString() };
  save();
  auth.issueSession(req, res);
  res.json({ ok: true });
});

api.post('/login', (req, res) => {
  const s = getState();
  if (!s.owner) return res.status(409).json({ error: 'Dashboard is not set up yet.' });
  const throttle = auth.checkLoginThrottle(req.ip);
  if (throttle.blocked) {
    return res.status(429).json({ error: `Too many attempts. Try again in ${throttle.retryAfter}s.` });
  }
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!auth.verifyPassword(password, s.owner.passwordHash)) {
    auth.recordLoginFailure(req.ip);
    return res.status(401).json({ error: 'Wrong password.' });
  }
  auth.clearLoginFailures(req.ip);
  auth.issueSession(req, res);
  res.json({ ok: true });
});

api.post('/logout', (req, res) => {
  auth.clearSession(req, res);
  res.json({ ok: true });
});

/* Public verification info: reveals nothing unless the panel token matches. */
api.get('/verify/info', (req, res) => {
  const s = getState();
  const panel = str(req.query.panel, 100);
  const ok = Boolean(
    s.config.panelEnabled && s.config.clientId && s.config.clientSecret && s.panelToken && panel === s.panelToken,
  );
  if (!ok) return res.json({ enabled: false });
  res.json({ enabled: true, title: s.config.panelTitle, message: s.config.panelMessage });
});

/* Restore can run before login only while the dashboard has no owner (fresh/reset state). */
api.post('/restore', (req, res) => {
  const current = getState();
  const alreadyInitialized = Boolean(current.owner);
  if (alreadyInitialized && !auth.isOwner(req)) {
    return res.status(401).json({ error: 'Owner login required.' });
  }
  const body = req.body || {};
  if (body.format && body.format !== 'discord-verify-dashboard-backup') {
    return res.status(400).json({ error: 'This file is not a dashboard backup.' });
  }
  const incoming = body.state || body;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return res.status(400).json({ error: 'Invalid backup file.' });
  }
  if (!incoming.config || typeof incoming.config !== 'object' || Array.isArray(incoming.config)) {
    return res.status(400).json({ error: 'Backup file is missing its settings section.' });
  }
  if (incoming.verified !== undefined && !Array.isArray(incoming.verified)) {
    return res.status(400).json({ error: 'Backup verified list is invalid.' });
  }
  if (incoming.commands !== undefined && !Array.isArray(incoming.commands)) {
    return res.status(400).json({ error: 'Backup commands list is invalid.' });
  }
  if (!alreadyInitialized) {
    const owner = incoming.owner;
    if (!owner || typeof owner !== 'object' || !/^scrypt:[0-9a-f]+:[0-9a-f]+$/.test(String(owner.passwordHash || ''))) {
      return res.status(400).json({ error: 'Backup file is missing a valid owner password. Download a fresh backup from your dashboard.' });
    }
  }
  try {
    const restored = replaceState(incoming);
    ensureSecrets();
    auth.issueSession(req, res);
    res.json({
      ok: true,
      verifiedCount: restored.verified.length,
      commandsCount: restored.commands.length,
    });
  } catch (err) {
    res.status(500).json({ error: `Could not restore backup: ${err.message}` });
  }
});

/* Everything below is owner-only. */
api.use(auth.requireOwner);

api.get('/dashboard', (req, res) => {
  const s = getState();
  res.json({
    config: publicConfig(),
    bot: bot.getBotStatus(),
    verifiedCount: s.verified.length,
    commandsCount: s.commands.length,
    commandsSyncedAt: s.commandsSyncedAt || null,
    panel: { token: s.panelToken, path: `/verify/${s.panelToken}`, url: `${baseUrl(req)}/verify/${s.panelToken}` },
    redirectUri: redirectUri(req),
  });
});

api.put('/config', async (req, res) => {
  const cfg = getState().config;
  const body = req.body || {};
  const errors = [];

  if (typeof body.botToken === 'string') {
    const token = body.botToken.trim().replace(/^(Bot|Bearer)\s+/i, '');
    if (!token) {
      cfg.botToken = '';
    } else {
      try {
        const me = await dc.getCurrentUser(token);
        cfg.botToken = token;
        if (!cfg.clientId && !str(body.clientId, 32)) cfg.clientId = me.id;
      } catch (err) {
        errors.push(`Bot token rejected: ${err.message}`);
      }
    }
  }

  if (body.clearClientSecret === true) cfg.clientSecret = '';
  else if (typeof body.clientSecret === 'string' && body.clientSecret.trim()) {
    cfg.clientSecret = body.clientSecret.trim();
  }

  if (typeof body.clientId === 'string') cfg.clientId = body.clientId.trim().slice(0, 32);
  if (typeof body.redirectUri === 'string') cfg.redirectUri = body.redirectUri.trim().slice(0, 300);
  if (typeof body.publicUrl === 'string') cfg.publicUrl = body.publicUrl.trim().replace(/\/+$/, '').slice(0, 300);
  if (typeof body.autoStart === 'boolean') cfg.autoStart = body.autoStart;
  if (typeof body.panelEnabled === 'boolean') cfg.panelEnabled = body.panelEnabled;
  if (typeof body.panelTitle === 'string') cfg.panelTitle = body.panelTitle.slice(0, 100);
  if (typeof body.panelMessage === 'string') cfg.panelMessage = body.panelMessage.slice(0, 500);

  save();

  if (errors.length) {
    return res.status(400).json({ error: errors.join(' '), config: publicConfig() });
  }

  if (cfg.autoStart && cfg.botToken && bot.getBotStatus().state !== 'connected' && process.env.DISABLE_BOT !== '1') {
    bot.connectBot().catch((err) => console.error('Bot auto-connect failed:', err.message));
  }

  res.json({ ok: true, config: publicConfig(), bot: bot.getBotStatus() });
});

api.post('/bot/connect', async (req, res) => {
  try {
    const status = await bot.connectBot();
    res.json({ ok: true, bot: status });
  } catch (err) {
    res.status(400).json({ error: err.message, bot: bot.getBotStatus() });
  }
});

api.post('/bot/disconnect', async (req, res) => {
  await bot.disconnectBot();
  res.json({ ok: true, bot: bot.getBotStatus() });
});

api.get('/bot/status', (req, res) => res.json({ bot: bot.getBotStatus() }));

api.get('/guilds', async (req, res) => {
  const cfg = getState().config;
  if (!cfg.botToken) return res.status(400).json({ error: 'Add your bot token in Settings first.' });
  try {
    const guilds = await dc.getBotGuilds(cfg.botToken);
    const list = (guilds || [])
      .map((g) => ({
        id: g.id,
        name: g.name,
        icon: g.icon || null,
        iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64` : null,
        owner: Boolean(g.owner),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ guilds: list });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

api.get('/guilds/:guildId/channels', async (req, res) => {
  const cfg = getState().config;
  if (!isSnowflake(req.params.guildId)) return res.status(400).json({ error: 'Invalid server id.' });
  try {
    const channels = await dc.getGuildChannels(cfg.botToken, req.params.guildId);
    const list = (channels || [])
      .filter((c) => c.type === 0 || c.type === 5)
      .map((c) => ({ id: c.id, name: c.name, type: c.type }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ channels: list });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

/* Pull the live member list of a server the bot is in. */
api.get('/guilds/:guildId/members', async (req, res) => {
  const cfg = getState().config;
  if (!cfg.botToken) return res.status(400).json({ error: 'Add your bot token in Settings first.' });
  if (!isSnowflake(req.params.guildId)) return res.status(400).json({ error: 'Invalid server id.' });
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 100);
  const query = str(req.query.q, 100);
  try {
    const members = await dc.getGuildMembers(cfg.botToken, req.params.guildId, { limit, query });
    const list = (members || []).map((m) => ({
      id: m.user?.id,
      username: m.user?.username || '',
      globalName: m.user?.global_name || null,
      nickname: m.nick || null,
      avatarUrl: m.user ? avatarUrl(m.user) : null,
      joinedAt: m.joined_at || null,
      bot: Boolean(m.user?.bot),
    }));
    res.json({ members: list });
  } catch (err) {
    const hint =
      err.status === 403
        ? ' Enable "Server Members Intent" in the Discord Developer Portal → Bot, and make sure the bot can view that server.'
        : '';
    res.status(err.status === 403 ? 403 : 502).json({ error: err.message + hint });
  }
});

api.get('/verified', (req, res) => {
  const s = getState();
  const q = str(req.query.q, 100).toLowerCase();
  const list = s.verified
    .filter(
      (v) =>
        !q ||
        v.username.toLowerCase().includes(q) ||
        (v.globalName || '').toLowerCase().includes(q) ||
        v.id.includes(q),
    )
    .sort((a, b) => String(b.verifiedAt).localeCompare(String(a.verifiedAt)))
    .map(publicVerified);
  res.json({ verified: list, total: s.verified.length });
});

api.post('/verified/:id/push', async (req, res) => {
  const guildId = str(req.body?.guildId, 25);
  if (!isSnowflake(guildId)) return res.status(400).json({ error: 'Choose a target server.' });
  const s = getState();
  const entry = s.verified.find((v) => v.id === req.params.id);
  if (!entry) return res.status(404).json({ error: 'That verified member is no longer in the list.' });
  try {
    const result = await pushVerifiedMember(entry, guildId);
    save();
    res.json({ ok: true, result, member: publicVerified(entry) });
  } catch (err) {
    entry.pushes = [{ guildId, at: new Date().toISOString(), ok: false, error: err.message }, ...(entry.pushes || [])].slice(0, 20);
    save();
    res.status(err.status === 400 ? 400 : 502).json({ error: err.message });
  }
});

api.post('/verified/push-batch', async (req, res) => {
  const guildId = str(req.body?.guildId, 25);
  if (!isSnowflake(guildId)) return res.status(400).json({ error: 'Choose a target server.' });
  const userIds = Array.isArray(req.body?.userIds)
    ? req.body.userIds.filter((x) => typeof x === 'string' && x.length <= 25).slice(0, 100)
    : [];
  if (!userIds.length) return res.status(400).json({ error: 'Select at least one verified member.' });

  const s = getState();
  const results = [];
  for (const id of userIds) {
    const entry = s.verified.find((v) => v.id === id);
    if (!entry) {
      results.push({ id, ok: false, error: 'Not in the verified list.' });
      continue;
    }
    try {
      await pushVerifiedMember(entry, guildId);
      results.push({ id, ok: true, username: entry.username });
    } catch (err) {
      entry.pushes = [{ guildId, at: new Date().toISOString(), ok: false, error: err.message }, ...(entry.pushes || [])].slice(0, 20);
      results.push({ id, ok: false, username: entry.username, error: err.message });
    }
  }
  save();
  res.json({ results, added: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
});

api.delete('/verified/:id', (req, res) => {
  const s = getState();
  const before = s.verified.length;
  s.verified = s.verified.filter((v) => v.id !== req.params.id);
  if (s.verified.length === before) return res.status(404).json({ error: 'Member not found.' });
  save();
  res.json({ ok: true });
});

/* Post the verify panel (message + link button) into a channel. */
api.post('/bot/panel', async (req, res) => {
  const channelId = str(req.body?.channelId, 25);
  const guildId = str(req.body?.guildId, 25);
  if (!isSnowflake(channelId)) return res.status(400).json({ error: 'Choose a channel.' });
  const s = getState();
  const cfg = s.config;
  if (!cfg.botToken) return res.status(400).json({ error: 'Add your bot token in Settings first.' });
  const url = `${baseUrl(req)}/verify/${s.panelToken}`;
  const payload = {
    content: (cfg.panelMessage || '').slice(0, 1500) || undefined,
    embeds: [
      {
        title: (cfg.panelTitle || 'Verification').slice(0, 100),
        description: 'Press **Verify** to sign in with Discord. You will be added to the verified member list.',
        color: 0x5865f2,
      },
    ],
    components: [
      {
        type: 1,
        components: [{ type: 2, style: 5, label: 'Verify', url }],
      },
    ],
  };
  try {
    const msg = await dc.createMessage(cfg.botToken, channelId, payload);
    res.json({
      ok: true,
      messageId: msg?.id || null,
      url: isSnowflake(guildId) ? `https://discord.com/channels/${guildId}/${channelId}/${msg?.id}` : null,
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

/* ------------------------------------------------------ custom commands -- */

function normalizeCommandInput(body = {}) {
  const name = str(body.name, 40).toLowerCase();
  const description = str(body.description, 200);
  const response = typeof body.response === 'string' ? body.response.slice(0, 2000) : '';
  const guildId = str(body.guildId, 25);
  const errors = [];
  if (!/^[a-z0-9_-]{1,32}$/.test(name)) {
    errors.push('Command name must be 1–32 characters: lowercase letters, numbers, - or _ only.');
  }
  if (description.length < 1) errors.push('Description is required (max 100 characters).');
  if (!response.trim()) errors.push('Response text is required (max 2000 characters).');
  if (guildId && !isSnowflake(guildId)) errors.push('Invalid server for a server-specific command.');
  return {
    errors,
    value: {
      name,
      description: description.slice(0, 100),
      response,
      ephemeral: Boolean(body.ephemeral),
      guildId: guildId || '',
      enabled: body.enabled === undefined ? true : Boolean(body.enabled),
    },
  };
}

api.get('/commands', (req, res) => {
  const s = getState();
  res.json({ commands: s.commands, syncedAt: s.commandsSyncedAt || null });
});

/* AI command builder: describe a command in plain language, get a draft back. */
api.post('/commands/generate', async (req, res) => {
  const description = str(req.body?.description, 1500);
  if (description.length < 3) {
    return res.status(400).json({ error: 'Describe what you want the command to do first.' });
  }
  try {
    const existingNames = getState().commands.map((c) => c.name);
    const result = await ai.generateCommandDraft(description, { existingNames });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

api.post('/commands', (req, res) => {
  const s = getState();
  const { errors, value } = normalizeCommandInput(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  const clash = s.commands.find((c) => c.name === value.name && (c.guildId || '') === value.guildId);
  if (clash) return res.status(409).json({ error: 'A command with that name already exists in that scope.' });
  const command = {
    id: crypto.randomUUID(),
    ...value,
    syncedAt: null,
    createdAt: new Date().toISOString(),
  };
  s.commands.push(command);
  save();
  res.status(201).json({ command });
});

api.put('/commands/:id', (req, res) => {
  const s = getState();
  const command = s.commands.find((c) => c.id === req.params.id);
  if (!command) return res.status(404).json({ error: 'Command not found.' });
  const { errors, value } = normalizeCommandInput({ ...command, ...req.body });
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  const clash = s.commands.find(
    (c) => c.id !== command.id && c.name === value.name && (c.guildId || '') === value.guildId,
  );
  if (clash) return res.status(409).json({ error: 'A command with that name already exists in that scope.' });
  Object.assign(command, value, { syncedAt: null });
  save();
  res.json({ command });
});

api.delete('/commands/:id', (req, res) => {
  const s = getState();
  const before = s.commands.length;
  s.commands = s.commands.filter((c) => c.id !== req.params.id);
  if (s.commands.length === before) return res.status(404).json({ error: 'Command not found.' });
  save();
  res.json({ ok: true });
});

api.post('/commands/sync', async (req, res) => {
  const s = getState();
  const cfg = s.config;
  if (!cfg.botToken || !cfg.clientId) {
    return res.status(400).json({ error: 'Add your bot token and client ID in Settings first.' });
  }
  const enabled = s.commands.filter((c) => c.enabled);
  const globalCommands = enabled.filter((c) => !c.guildId).map((c) => ({ name: c.name, description: c.description, type: 1 }));
  const byGuild = new Map();
  for (const c of enabled.filter((c) => c.guildId)) {
    if (!byGuild.has(c.guildId)) byGuild.set(c.guildId, []);
    byGuild.get(c.guildId).push({ name: c.name, description: c.description, type: 1 });
  }

  const report = [];
  try {
    await dc.putGlobalCommands(cfg.botToken, cfg.clientId, globalCommands);
    report.push({ scope: 'global', count: globalCommands.length });
    for (const [guildId, list] of byGuild) {
      await dc.putGuildCommands(cfg.botToken, cfg.clientId, guildId, list);
      report.push({ scope: `server ${guildId}`, count: list.length });
    }
    const now = new Date().toISOString();
    for (const c of s.commands) c.syncedAt = c.enabled ? now : null;
    s.commandsSyncedAt = now;
    save();
    res.json({ ok: true, report, syncedAt: now });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

/* Backup: lets the owner save state before an update/redeploy. */
api.get('/backup', (req, res) => {
  const payload = {
    format: 'discord-verify-dashboard-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    state: getState(),
  };
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `attachment; filename="dashboard-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(payload);
});

app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown API route.' }));

/* ------------------------------------------------------- OAuth2 verification */

app.get('/auth/discord/start', (req, res) => {
  const s = ensureSecrets();
  const cfg = s.config;
  const panel = str(req.query.panel, 100);
  if (!cfg.panelEnabled || panel !== s.panelToken) {
    return res.status(404).type('text/plain').send('Verification is not available right now.');
  }
  const uri = redirectUri(req);
  if (!cfg.clientId || !cfg.clientSecret) {
    return res.status(500).type('text/plain').send('Verification is not configured yet: add the OAuth2 Client ID and Client Secret in the dashboard.');
  }
  const nonce = crypto.randomBytes(16).toString('base64url');
  const state = auth.signToken({ kind: 'oauth', panel, nonce }, 10 * 60 * 1000);
  auth.setCookie(res, auth.OAUTH_COOKIE, nonce, { maxAge: 10 * 60 * 1000, secure: Boolean(req.secure) });
  res.redirect(302, dc.oauthAuthorizeUrl({ clientId: cfg.clientId, redirectUri: uri, state, scope: 'identify guilds.join' }));
});

app.get('/auth/discord/callback', async (req, res) => {
  const s = ensureSecrets();
  const cfg = s.config;

  if (req.query.error) {
    return res.redirect(302, `/verify/${s.panelToken}?error=${encodeURIComponent(str(req.query.error, 60))}`);
  }

  const payload = typeof req.query.state === 'string' ? auth.verifyToken(req.query.state) : null;
  const nonce = auth.parseCookies(req)[auth.OAUTH_COOKIE];
  if (!payload || payload.kind !== 'oauth' || !nonce || nonce !== payload.nonce || payload.panel !== s.panelToken) {
    return res.status(400).type('text/plain').send('This verification link expired or is invalid. Go back and start again.');
  }
  const code = str(req.query.code, 200);
  if (!code) return res.status(400).type('text/plain').send('Missing authorization code.');

  try {
    const token = await dc.exchangeCode({
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      code,
      redirectUri: redirectUri(req),
    });
    if (!token || !token.access_token) throw new Error('Discord did not return an access token.');
    const user = await dc.getOAuthUser(token.access_token);
    upsertVerified(s, user, token);
    save();
    auth.setCookie(res, auth.OAUTH_COOKIE, '', { maxAge: 0, secure: Boolean(req.secure) });
    const name = encodeURIComponent(user.global_name || user.username || 'member');
    res.redirect(302, `/verify/${payload.panel}/success?name=${name}`);
  } catch (err) {
    console.error('OAuth callback failed:', err.message);
    res.status(400).type('text/plain').send(`Verification failed: ${escapeHtml(err.message)}`);
  }
});

/* ------------------------------------------------------------ static client */

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, { index: false, maxAge: '1h' }));
}

app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/auth/')) return next();
  const indexFile = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(indexFile)) {
    return res.status(503).type('text/plain').send('Client bundle is not built yet. Run "npm run build" first.');
  }
  return res.sendFile(indexFile);
});

app.use((err, req, res, _next) => {
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
  console.error('Unhandled error:', err?.message || err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Unexpected server error.' });
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const server = app.listen(PORT, HOST, () => {
  console.log(`Verification dashboard listening on http://${HOST}:${server.address().port}`);
  const s = getState();
  if (s.config.autoStart && s.config.botToken && process.env.DISABLE_BOT !== '1') {
    bot.connectBot().catch((err) => console.error('Bot failed to start:', err.message));
  }
});

export { app, server };
export default app;
