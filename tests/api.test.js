import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* ---------------------- mock Discord REST API (local) ---------------------- */

const mock = {
  calls: [],
  addedMembers: [],
  messages: [],
  commands: { global: null, guilds: {} },
};

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
}

const mockServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const bodyText = await readBody(req);
  const auth = req.headers.authorization || '';
  mock.calls.push({ method: req.method, path: url.pathname, auth });
  const json = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(data === undefined ? '' : JSON.stringify(data));
  };
  const p = url.pathname;

  if (p === '/oauth2/token' && req.method === 'POST') {
    const form = new URLSearchParams(bodyText);
    if (form.get('client_secret') !== 'secret-123' || form.get('client_id') !== 'app-555') {
      return json(401, { error: 'invalid_client' });
    }
    if (form.get('grant_type') === 'authorization_code') {
      if (form.get('code') !== 'good-code') return json(400, { error: 'invalid_grant' });
      return json(200, {
        access_token: 'user-access-9001',
        token_type: 'Bearer',
        expires_in: 604800,
        refresh_token: 'refresh-9001',
        scope: 'identify guilds.join',
      });
    }
    if (form.get('grant_type') === 'refresh_token') {
      if (form.get('refresh_token') !== 'refresh-9001') return json(400, { error: 'invalid_grant' });
      return json(200, {
        access_token: 'user-access-9001-new',
        expires_in: 604800,
        refresh_token: 'refresh-9001',
        scope: 'identify guilds.join',
      });
    }
    return json(400, { error: 'unsupported_grant_type' });
  }

  if (p === '/users/@me' && req.method === 'GET') {
    if (auth === 'Bot bot-token-abc') {
      return json(200, { id: 'app-555', username: 'VerifierBot', discriminator: '0001', bot: true });
    }
    if (auth === 'Bearer user-access-9001' || auth === 'Bearer user-access-9001-new') {
      return json(200, { id: '9001', username: 'alice', global_name: 'Alice', discriminator: '0' });
    }
    return json(401, { message: '401: Unauthorized', code: 0 });
  }

  if (p === '/users/@me/guilds' && req.method === 'GET') {
    if (auth !== 'Bot bot-token-abc') return json(401, { message: '401: Unauthorized' });
    return json(200, [
      { id: '222', name: 'Beta Guild', icon: null, owner: false },
      { id: '111', name: 'Alpha Guild', icon: null, owner: true },
    ]);
  }

  if (p === '/guilds/111/channels' && req.method === 'GET') {
    return json(200, [
      { id: '333', name: 'general', type: 0 },
      { id: '334', name: 'Voice', type: 2 },
      { id: '335', name: 'verify', type: 0 },
    ]);
  }

  if (p === '/guilds/111/members' && req.method === 'GET') {
    const q = url.searchParams.get('query') || '';
    const members = [
      { user: { id: '9001', username: 'alice', global_name: 'Alice', avatar: null, bot: false }, nick: null, joined_at: '2024-01-02T00:00:00Z' },
      { user: { id: '9002', username: 'bob', global_name: null, avatar: null, bot: false }, nick: 'Bobby', joined_at: '2024-02-03T00:00:00Z' },
    ];
    return json(200, members.filter((m) => !q || m.user.username.includes(q)));
  }

  if (p.startsWith('/guilds/') && req.method === 'PUT' && /\/members\/\d+$/.test(p)) {
    const parts = p.split('/');
    const parsed = JSON.parse(bodyText || '{}');
    if (!parsed.access_token) return json(400, { message: 'access_token required' });
    if (parts[2] === '999') return json(403, { message: 'Missing Access', code: 50001 });
    mock.addedMembers.push({ guildId: parts[2], userId: parts[4], accessToken: parsed.access_token });
    res.writeHead(204);
    res.end();
    return undefined;
  }

  if (p.startsWith('/channels/') && p.endsWith('/messages') && req.method === 'POST') {
    mock.messages.push({ channelId: p.split('/')[2], body: JSON.parse(bodyText) });
    return json(200, { id: 'msg-1' });
  }

  if (p.startsWith('/applications/') && p.endsWith('/commands') && req.method === 'PUT') {
    const parts = p.split('/');
    const body = JSON.parse(bodyText);
    if (parts.length === 4) mock.commands.global = { appId: parts[2], body };
    else mock.commands.guilds[parts[4]] = { appId: parts[2], body };
    return json(200, body.map((c, i) => ({ ...c, id: String(i + 1) })));
  }

  return json(404, { message: `mock: no route ${req.method} ${p}` });
});

/* ------------------------------- test helpers ------------------------------- */

let base;
let appServer;
let ownerJar;

class Jar {
  constructor() {
    this.cookies = new Map();
  }
  update(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(';');
      const idx = pair.indexOf('=');
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a));
      if (!value || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

async function req(jar, method, pathname, body) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const cookie = jar?.header();
  if (cookie) headers.cookie = cookie;
  const res = await fetch(base + pathname, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  jar?.update(res);
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  await new Promise((resolve) => mockServer.listen(0, '0.0.0.0', resolve));
  process.env.DISCORD_API_BASE = `http://127.0.0.1:${mockServer.address().port}`;
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-test-'));
  process.env.PORT = '0';
  process.env.HOST = '0.0.0.0';
  process.env.DISABLE_BOT = '1';
  delete process.env.SESSION_SECRET;

  const mod = await import('../server/index.js');
  appServer = mod.server;
  await new Promise((resolve) => {
    if (appServer.listening) return resolve();
    appServer.once('listening', resolve);
  });
  base = `http://127.0.0.1:${appServer.address().port}`;
});

after(async () => {
  await new Promise((resolve) => appServer.close(resolve));
  await new Promise((resolve) => mockServer.close(resolve));
});

/* ---------------------------------- tests ---------------------------------- */

test('owner setup: dashboard is inaccessible until the owner password is created', async () => {
  const anon = new Jar();
  const session = await req(anon, 'GET', '/api/session');
  assert.equal(session.status, 200);
  assert.equal(session.data.initialized, false);
  assert.equal(session.data.authenticated, false);
  assert.match(session.data.panelPath, /^\/verify\/[A-Za-z0-9_-]+$/);

  assert.equal((await req(anon, 'GET', '/api/dashboard')).status, 401);
  assert.equal((await req(anon, 'GET', '/api/verified')).status, 401);
  assert.equal((await req(anon, 'GET', '/api/commands')).status, 401);
  assert.equal((await req(anon, 'GET', '/api/guilds')).status, 401);

  const weak = await req(anon, 'POST', '/api/setup', { password: 'short' });
  assert.equal(weak.status, 400);

  ownerJar = new Jar();
  const setup = await req(ownerJar, 'POST', '/api/setup', { password: 'owner-password-1' });
  assert.equal(setup.status, 200);
  assert.ok(ownerJar.cookies.has('dv_session'));

  const again = await req(new Jar(), 'POST', '/api/setup', { password: 'another-password' });
  assert.equal(again.status, 409);

  const after = await req(ownerJar, 'GET', '/api/session');
  assert.equal(after.data.initialized, true);
  assert.equal(after.data.authenticated, true);

  const badLogin = await req(new Jar(), 'POST', '/api/login', { password: 'wrong-password' });
  assert.equal(badLogin.status, 401);

  const loginJar = new Jar();
  const login = await req(loginJar, 'POST', '/api/login', { password: 'owner-password-1' });
  assert.equal(login.status, 200);
  assert.equal((await req(loginJar, 'GET', '/api/dashboard')).status, 200);

  const dash = await req(ownerJar, 'GET', '/api/dashboard');
  assert.equal(dash.status, 200);
  assert.equal(dash.data.config.hasBotToken, false);
  assert.match(dash.data.panel.url, /\/verify\/[A-Za-z0-9_-]+$/);
  assert.equal(dash.data.redirectUri, `${base}/auth/discord/callback`);
});

test('config: bot token is validated against Discord and secrets are never returned', async () => {
  const bad = await req(ownerJar, 'PUT', '/api/config', { botToken: 'wrong-token' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Bot token rejected/);
  assert.equal(bad.data.config.hasBotToken, false);

  const good = await req(ownerJar, 'PUT', '/api/config', {
    botToken: 'bot-token-abc',
    clientId: 'app-555',
    clientSecret: 'secret-123',
    redirectUri: `${base}/auth/discord/callback`,
  });
  assert.equal(good.status, 200);
  assert.equal(good.data.config.hasBotToken, true);
  assert.equal(good.data.config.botTokenHint, '…-abc');
  assert.equal(good.data.config.hasClientSecret, true);

  const dash = await req(ownerJar, 'GET', '/api/dashboard');
  const raw = JSON.stringify(dash.data);
  assert.ok(!raw.includes('bot-token-abc'), 'bot token must never be sent to the client');
  assert.ok(!raw.includes('secret-123'), 'client secret must never be sent to the client');

  const meCalls = mock.calls.filter((c) => c.path === '/users/@me' && c.auth === 'Bot bot-token-abc');
  assert.ok(meCalls.length >= 1, 'bot token was validated against Discord /users/@me');
});

test('guilds, channels and member pull use the bot token against Discord', async () => {
  const guilds = await req(ownerJar, 'GET', '/api/guilds');
  assert.equal(guilds.status, 200);
  assert.deepEqual(
    guilds.data.guilds.map((g) => g.name),
    ['Alpha Guild', 'Beta Guild'],
  );

  const channels = await req(ownerJar, 'GET', '/api/guilds/111/channels');
  assert.equal(channels.status, 200);
  assert.deepEqual(
    channels.data.channels.map((c) => c.name),
    ['general', 'verify'],
  );

  const members = await req(ownerJar, 'GET', '/api/guilds/111/members?limit=100');
  assert.equal(members.status, 200);
  assert.equal(members.data.members.length, 2);
  assert.equal(members.data.members[0].username, 'alice');
  assert.equal(members.data.members[1].nickname, 'Bobby');
  assert.equal(members.data.members[0].joinedAt, '2024-01-02T00:00:00Z');

  const search = await req(ownerJar, 'GET', '/api/guilds/111/members?q=bob');
  assert.equal(search.data.members.length, 1);
  assert.equal(search.data.members[0].username, 'bob');

  const invalid = await req(ownerJar, 'GET', '/api/guilds/not-a-snowflake/members');
  assert.equal(invalid.status, 400);
});

test('verify panel with Verify button is posted into a channel', async () => {
  const dash = await req(ownerJar, 'GET', '/api/dashboard');
  mock.messages.length = 0;
  const posted = await req(ownerJar, 'POST', '/api/bot/panel', { guildId: '111', channelId: '333' });
  assert.equal(posted.status, 200);
  assert.equal(posted.data.messageId, 'msg-1');
  assert.equal(mock.messages.length, 1);
  const sent = mock.messages[0];
  assert.equal(sent.channelId, '333');
  assert.equal(sent.body.components[0].components[0].label, 'Verify');
  assert.equal(sent.body.components[0].components[0].url, dash.data.panel.url);

  const badChannel = await req(ownerJar, 'POST', '/api/bot/panel', { channelId: 'nope' });
  assert.equal(badChannel.status, 400);
});

test('OAuth verification: only the owner sees the verified list, and members are stored once', async () => {
  const panelPath = (await req(ownerJar, 'GET', '/api/session')).data.panelPath;
  const panelToken = panelPath.split('/').pop();

  const info = await req(new Jar(), 'GET', `/api/verify/info?panel=${panelToken}`);
  assert.equal(info.data.enabled, true);
  assert.ok(info.data.title.length > 0);
  const wrongInfo = await req(new Jar(), 'GET', '/api/verify/info?panel=wrong-token');
  assert.equal(wrongInfo.data.enabled, false);

  const start = await req(new Jar(), 'GET', `/auth/discord/start?panel=${panelToken}`);
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.get('location'));
  assert.equal(authorize.pathname, '/oauth2/authorize');
  assert.equal(authorize.searchParams.get('client_id'), 'app-555');
  assert.equal(authorize.searchParams.get('scope'), 'identify guilds.join');
  assert.equal(authorize.searchParams.get('redirect_uri'), `${base}/auth/discord/callback`);
  const state = authorize.searchParams.get('state');
  assert.ok(state);

  // Callback without the CSRF nonce cookie must fail.
  const forged = await req(new Jar(), 'GET', `/auth/discord/callback?code=good-code&state=${encodeURIComponent(state)}`);
  assert.equal(forged.status, 400);

  const visitor = new Jar();
  const start2 = await req(visitor, 'GET', `/auth/discord/start?panel=${panelToken}`);
  const state2 = new URL(start2.headers.get('location')).searchParams.get('state');
  assert.ok(visitor.cookies.has('dv_oauth'));

  const badCode = await req(visitor, 'GET', `/auth/discord/callback?code=bad-code&state=${encodeURIComponent(state2)}`);
  assert.equal(badCode.status, 400);

  const visitor2 = new Jar();
  const start3 = await req(visitor2, 'GET', `/auth/discord/start?panel=${panelToken}`);
  const state3 = new URL(start3.headers.get('location')).searchParams.get('state');
  const callback = await req(
    visitor2,
    'GET',
    `/auth/discord/callback?code=good-code&state=${encodeURIComponent(state3)}`,
  );
  assert.equal(callback.status, 302);
  const loc = callback.headers.get('location');
  assert.match(loc, /^\/verify\/[^/]+\/success\?name=Alice$/);

  const verified = await req(ownerJar, 'GET', '/api/verified');
  assert.equal(verified.status, 200);
  assert.equal(verified.data.total, 1);
  const member = verified.data.verified[0];
  assert.equal(member.id, '9001');
  assert.equal(member.username, 'alice');
  assert.equal(member.globalName, 'Alice');
  assert.equal(member.hasToken, true);
  assert.ok(member.verifiedAt);
  assert.ok(!JSON.stringify(verified.data).includes('user-access-9001'), 'OAuth tokens are never exposed');

  // Anonymous visitors can never see the verified list.
  assert.equal((await req(new Jar(), 'GET', '/api/verified')).status, 401);

  // Verifying again updates the same entry instead of duplicating it.
  const visitor3 = new Jar();
  const start4 = await req(visitor3, 'GET', `/auth/discord/start?panel=${panelToken}`);
  const state4 = new URL(start4.headers.get('location')).searchParams.get('state');
  const again = await req(visitor3, 'GET', `/auth/discord/callback?code=good-code&state=${encodeURIComponent(state4)}`);
  assert.equal(again.status, 302);
  const verifiedAgain = await req(ownerJar, 'GET', '/api/verified');
  assert.equal(verifiedAgain.data.total, 1);

  const dash = await req(ownerJar, 'GET', '/api/dashboard');
  assert.equal(dash.data.verifiedCount, 1);
});

test('push verified members into any guild the bot is in', async () => {
  mock.addedMembers.length = 0;

  const pushed = await req(ownerJar, 'POST', '/api/verified/9001/push', { guildId: '111' });
  assert.equal(pushed.status, 200);
  assert.equal(pushed.data.ok, true);
  assert.deepEqual(mock.addedMembers[0], { guildId: '111', userId: '9001', accessToken: 'user-access-9001' });
  assert.equal(pushed.data.member.pushes[0].guildId, '111');
  assert.equal(pushed.data.member.pushes[0].ok, true);

  // Force the OAuth token to look expired: the server must refresh it and retry with the new token.
  const store = await import('../server/store.js');
  store.getState().verified[0].expiresAt = new Date(Date.now() - 3600_000).toISOString();
  const refreshed = await req(ownerJar, 'POST', '/api/verified/9001/push', { guildId: '222' });
  assert.equal(refreshed.status, 200);
  assert.equal(mock.addedMembers[1].guildId, '222');
  assert.equal(mock.addedMembers[1].accessToken, 'user-access-9001-new');

  const missing = await req(ownerJar, 'POST', '/api/verified/12345/push', { guildId: '111' });
  assert.equal(missing.status, 404);

  const badGuild = await req(ownerJar, 'POST', '/api/verified/9001/push', { guildId: 'nope' });
  assert.equal(badGuild.status, 400);

  const batch = await req(ownerJar, 'POST', '/api/verified/push-batch', { guildId: '111', userIds: ['9001', '12345'] });
  assert.equal(batch.status, 200);
  assert.equal(batch.data.added, 1);
  assert.equal(batch.data.failed, 1);
  assert.equal(batch.data.results.find((r) => r.id === '12345').ok, false);

  const empty = await req(ownerJar, 'POST', '/api/verified/push-batch', { guildId: '111', userIds: [] });
  assert.equal(empty.status, 400);
});

test('custom command creator: validation, edit, delete and sync to Discord', async () => {
  const invalidName = await req(ownerJar, 'POST', '/api/commands', { name: 'Bad Name!', description: 'x', response: 'y' });
  assert.equal(invalidName.status, 400);
  const noResponse = await req(ownerJar, 'POST', '/api/commands', { name: 'hello', description: 'x', response: '  ' });
  assert.equal(noResponse.status, 400);

  const created = await req(ownerJar, 'POST', '/api/commands', {
    name: 'hello',
    description: 'Greets the caller',
    response: 'Hello {user}, welcome to {server}!',
    ephemeral: false,
  });
  assert.equal(created.status, 201);
  const helloId = created.data.command.id;
  assert.equal(created.data.command.syncedAt, null);

  const dup = await req(ownerJar, 'POST', '/api/commands', {
    name: 'hello',
    description: 'again',
    response: 'again',
  });
  assert.equal(dup.status, 409);

  const scoped = await req(ownerJar, 'POST', '/api/commands', {
    name: 'ping',
    description: 'Answers pong',
    response: 'Pong!',
    guildId: '111',
    ephemeral: true,
  });
  assert.equal(scoped.status, 201);
  const pingId = scoped.data.command.id;

  const edited = await req(ownerJar, 'PUT', `/api/commands/${helloId}`, {
    name: 'hello',
    description: 'Says hi to the caller',
    response: 'Hi {user}!',
    enabled: true,
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.command.response, 'Hi {user}!');
  assert.equal(edited.data.command.description, 'Says hi to the caller');

  const synced = await req(ownerJar, 'POST', '/api/commands/sync');
  assert.equal(synced.status, 200);
  assert.equal(synced.data.ok, true);
  assert.deepEqual(
    mock.commands.global.body.map((c) => c.name),
    ['hello'],
  );
  assert.equal(mock.commands.global.appId, 'app-555');
  assert.deepEqual(
    mock.commands.guilds['111'].body.map((c) => c.name),
    ['ping'],
  );

  const list = await req(ownerJar, 'GET', '/api/commands');
  assert.equal(list.data.commands.length, 2);
  assert.ok(list.data.syncedAt);
  assert.ok(list.data.commands.every((c) => c.syncedAt));

  const removed = await req(ownerJar, 'DELETE', `/api/commands/${pingId}`);
  assert.equal(removed.status, 200);
  assert.equal((await req(ownerJar, 'DELETE', `/api/commands/${pingId}`)).status, 404);
  assert.equal((await req(ownerJar, 'GET', '/api/commands')).data.commands.length, 1);
});

test('bot response placeholders render for slash command replies', async () => {
  const { renderResponse } = await import('../server/bot.js');
  const out = renderResponse('Hello {user} (@{username} / {displayname}) in {server} with {membercount} members', {
    user: '<@9001>',
    username: 'alice',
    displayname: 'Alice',
    server: 'Alpha Guild',
    membercount: 42,
  });
  assert.equal(out, 'Hello <@9001> (@alice / Alice) in Alpha Guild with 42 members');
  assert.equal(renderResponse('No placeholders here', {}), 'No placeholders here');
});

test('discord.js REST base is not version-doubled (gateway login 404 regression)', async () => {
  const seen = [];
  const capture = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'app-555', username: 'VerifierBot' }));
  });
  await new Promise((resolve) => capture.listen(0, '0.0.0.0', resolve));
  const prev = process.env.DISCORD_API_BASE;
  process.env.DISCORD_API_BASE = `http://127.0.0.1:${capture.address().port}/api/v10`;
  try {
    const { restOptions } = await import('../server/bot.js');
    const opts = restOptions();
    assert.deepEqual(opts, { api: `http://127.0.0.1:${capture.address().port}/api`, version: '10' });
    const { Client, GatewayIntentBits } = await import('discord.js');
    const c = new Client({ intents: [GatewayIntentBits.Guilds], rest: opts });
    await c.rest.get('/users/@me', { auth: false, headers: { Authorization: 'Bot bot-token-abc' } });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/api/v10/users/@me', 'login request must hit /api/v10/users/@me, not /api/v10/v10/...');
    assert.equal(seen[0].auth, 'Bot bot-token-abc');
    await c.destroy();
  } finally {
    process.env.DISCORD_API_BASE = prev;
    await new Promise((resolve) => capture.close(resolve));
  }
});

test('connectBot() logs in against the correct versioned Discord REST paths (mock Discord)', async () => {
  const seen = [];
  const prevBase = process.env.DISCORD_API_BASE;
  const routes = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    seen.push({ path: url.pathname, method: req.method, auth: req.headers.authorization });
    const json = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (url.pathname === '/api/v10/gateway/bot') {
      if (req.headers.authorization !== 'Bot bot-token-abc') return json(401, { message: '401: Unauthorized', code: 0 });
      // Stop before dialing a real gateway socket: reaching this route proves login built the right URL.
      return json(400, { message: 'gateway disabled for test', code: 0 });
    }
    return json(404, { message: `no route ${req.method} ${url.pathname}` });
  });
  await new Promise((resolve) => routes.listen(0, '0.0.0.0', resolve));
  process.env.DISCORD_API_BASE = `http://127.0.0.1:${routes.address().port}/api/v10`;
  try {
    const { connectBot, disconnectBot } = await import('../server/bot.js');
    const err = await connectBot().then(() => null, (e) => e);
    assert.ok(err, 'connectBot should reject when the gateway is unavailable');
    assert.match(err.message, /gateway disabled for test/);
    assert.ok(!/404/.test(err.message), `login must not hit a doubled /v10 path: ${err.message}`);
    assert.ok(
      seen.some((r) => r.path === '/api/v10/gateway/bot' && r.auth === 'Bot bot-token-abc'),
      `login must request /api/v10/gateway/bot with the bot token, saw: ${JSON.stringify(seen)}`,
    );
    assert.ok(!seen.some((r) => r.path.includes('/v10/v10/')), 'no doubled /v10 path may be requested');
    await disconnectBot();
  } finally {
    process.env.DISCORD_API_BASE = prevBase;
    await new Promise((resolve) => routes.close(resolve));
  }
});

test('AI command builder endpoint drafts commands and backup/restore preserves state', async () => {
  const prevUrl = process.env.AI_TEXT_URL;
  const prevTimeout = process.env.AI_TIMEOUT_MS;
  process.env.AI_TEXT_URL = 'http://127.0.0.1:9';
  process.env.AI_TIMEOUT_MS = '500';
  try {
    const empty = await req(ownerJar, 'POST', '/api/commands/generate', { description: 'x' });
    assert.equal(empty.status, 400);

    const res = await req(ownerJar, 'POST', '/api/commands/generate', {
      description: 'Make a /rules command only the caller can see and says: Be kind to everyone',
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.source, 'fallback');
    assert.match(res.data.draft.name, /^rules/);
    assert.match(res.data.draft.response, /Be kind to everyone/);
    assert.equal(res.data.draft.ephemeral, true);

    const unauth = await req(new Jar(), 'POST', '/api/commands/generate', { description: 'make a hello command' });
    assert.equal(unauth.status, 401);

    const backup = await req(ownerJar, 'GET', '/api/backup');
    assert.equal(backup.status, 200);
    assert.equal(backup.data.format, 'discord-verify-dashboard-backup');
    assert.ok(backup.data.state && backup.data.state.config);
    const saved = JSON.parse(JSON.stringify(backup.data));
    const beforeCount = saved.state.verified.length;

    const add = await req(ownerJar, 'POST', '/api/commands', {
      name: 'tempcmd',
      description: 'temporary command',
      response: 'hi {user}',
      enabled: true,
    });
    assert.equal(add.status, 201);
    assert.ok((await req(ownerJar, 'GET', '/api/commands')).data.commands.some((c) => c.name === 'tempcmd'));

    const restore = await req(ownerJar, 'POST', '/api/restore', saved);
    assert.equal(restore.status, 200);
    assert.equal(restore.data.ok, true);
    assert.equal(restore.data.verifiedCount, beforeCount);
    assert.ok(!(await req(ownerJar, 'GET', '/api/commands')).data.commands.some((c) => c.name === 'tempcmd'));

    const badRestore = await req(ownerJar, 'POST', '/api/restore', {
      format: 'discord-verify-dashboard-backup',
      state: { config: 'nope' },
    });
    assert.equal(badRestore.status, 400);
  } finally {
    if (prevUrl === undefined) delete process.env.AI_TEXT_URL;
    else process.env.AI_TEXT_URL = prevUrl;
    if (prevTimeout === undefined) delete process.env.AI_TIMEOUT_MS;
    else process.env.AI_TIMEOUT_MS = prevTimeout;
  }
});

test('reset dashboard can be recovered from backup on the setup screen with the original owner password', async () => {
  const saved = JSON.parse(JSON.stringify((await req(ownerJar, 'GET', '/api/backup')).data));
  assert.ok(saved.state.owner && saved.state.owner.passwordHash);
  const verifiedBefore = saved.state.verified.length;

  const store = await import('../server/store.js');
  store.replaceState({});

  const anon = new Jar();
  const session = await req(anon, 'GET', '/api/session');
  assert.equal(session.data.initialized, false);

  const missingOwner = {
    format: 'discord-verify-dashboard-backup',
    state: { ...saved.state, owner: null },
  };
  const reject = await req(anon, 'POST', '/api/restore', missingOwner);
  assert.equal(reject.status, 400);

  const fresh = new Jar();
  const restore = await req(fresh, 'POST', '/api/restore', saved);
  assert.equal(restore.status, 200);
  assert.equal(restore.data.ok, true);
  assert.equal(restore.data.verifiedCount, verifiedBefore);
  assert.ok(fresh.cookies.has('dv_session'));

  const dash = await req(fresh, 'GET', '/api/dashboard');
  assert.equal(dash.status, 200);
  assert.equal(dash.data.verifiedCount, verifiedBefore);

  const oldPassword = await req(new Jar(), 'POST', '/api/login', { password: 'owner-password-1' });
  assert.equal(oldPassword.status, 200);
});

test('logout ends the owner session', async () => {
  const tempJar = new Jar();
  assert.equal((await req(tempJar, 'POST', '/api/login', { password: 'owner-password-1' })).status, 200);
  assert.equal((await req(tempJar, 'GET', '/api/dashboard')).status, 200);
  assert.equal((await req(tempJar, 'POST', '/api/logout')).status, 200);
  assert.equal((await req(tempJar, 'GET', '/api/dashboard')).status, 401);
});
