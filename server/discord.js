export class DiscordApiError extends Error {
  constructor(message, status, code = null) {
    super(message);
    this.name = 'DiscordApiError';
    this.status = status;
    this.code = code;
  }
}

/** Discord REST base. Overridable so tests can point at a local mock. */
export function apiBase() {
  return (process.env.DISCORD_API_BASE || 'https://discord.com/api/v10').replace(/\/+$/, '');
}

async function request(method, pathname, opts = {}) {
  const { botToken, accessToken, body, form } = opts;
  const headers = { Accept: 'application/json' };
  if (botToken) headers.Authorization = `Bot ${botToken}`;
  else if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  let payload;
  if (form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    payload = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(`${apiBase()}${pathname}`, { method, headers, body: payload });
  } catch (err) {
    throw new DiscordApiError(`Could not reach Discord: ${err.message}`, 0);
  }

  if (res.status === 204) return null;

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const code = data && typeof data.code === 'number' ? data.code : null;
    let message = (data && (data.message || data.error_description || data.error)) || `Discord API error (${res.status})`;
    if (res.status === 401) message = 'Discord rejected the credentials (invalid token or client secret).';
    if (code === 50013) message = 'Missing permissions: give the bot Administrator (or Manage Server + Create Invite) in that server.';
    if (code === 50001) message = 'Missing access: the bot cannot see that channel or server.';
    if (res.status === 429) message = 'Discord rate limit hit. Wait a moment and try again.';
    throw new DiscordApiError(message, res.status, code);
  }
  return data;
}

export function getCurrentUser(botToken) {
  return request('GET', '/users/@me', { botToken });
}

export function getBotGuilds(botToken) {
  return request('GET', '/users/@me/guilds', { botToken });
}

export function getGuildChannels(botToken, guildId) {
  return request('GET', `/guilds/${guildId}/channels`, { botToken });
}

export function getGuildMembers(botToken, guildId, { limit = 50, query = '' } = {}) {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (query) qs.set('query', query);
  return request('GET', `/guilds/${guildId}/members?${qs.toString()}`, { botToken });
}

/** Adds a user to a guild using their OAuth2 `guilds.join` access token. */
export function addGuildMember(botToken, guildId, userId, accessToken) {
  return request('PUT', `/guilds/${guildId}/members/${userId}`, {
    botToken,
    body: { access_token: accessToken },
  });
}

export function createMessage(botToken, channelId, body) {
  return request('POST', `/channels/${channelId}/messages`, { botToken, body });
}

export function exchangeCode({ clientId, clientSecret, code, redirectUri }) {
  return request('POST', '/oauth2/token', {
    form: {
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    },
  });
}

export function refreshOAuthToken({ clientId, clientSecret, refreshToken }) {
  return request('POST', '/oauth2/token', {
    form: {
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    },
  });
}

export function getOAuthUser(accessToken) {
  return request('GET', '/users/@me', { accessToken });
}

export function oauthAuthorizeUrl({ clientId, redirectUri, state, scope }) {
  const qs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope,
    state,
  });
  return `${apiBase()}/oauth2/authorize?${qs.toString()}`;
}

export function putGlobalCommands(botToken, appId, commands) {
  return request('PUT', `/applications/${appId}/commands`, { botToken, body: commands });
}

export function putGuildCommands(botToken, appId, guildId, commands) {
  return request('PUT', `/applications/${appId}/guilds/${guildId}/commands`, { botToken, body: commands });
}
