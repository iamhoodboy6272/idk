/**
 * AI command builder: turns a plain-language description into a Discord slash
 * command draft (name, description, response, visibility) that the dashboard
 * can drop into the existing command form.
 *
 * Uses Pollinations' keyless text API by default (override with AI_TEXT_URL /
 * AI_MODEL, or set AI_API_KEY for the OpenAI-compatible endpoint). If the AI
 * service is unreachable or rate-limited, a deterministic local draft is
 * returned so the feature still produces something usable.
 */

const SYSTEM_PROMPT = `You turn a user's plain-language description into ONE Discord slash command for a bot that replies with static text.
Return ONLY a JSON object, no markdown, with exactly these keys:
{"name":"...","description":"...","response":"...","ephemeral":false}

Rules:
- name: lowercase letters, numbers, - or _ only, 1-32 chars, no leading slash.
- description: 1-100 chars, shown in Discord's command picker.
- response: 1-2000 chars, the bot's reply text. Available placeholders: {user} (mentions caller), {username}, {displayname}, {server}, {membercount}. Use them when natural.
- ephemeral: true only when the user asks for a private/hidden reply only the caller sees.
- The bot can only send static text (with placeholders). It cannot run code, flip coins, take arguments, or fetch live data. If asked for that, write a helpful static message and mention what to edit, but keep it natural and short.
- Do not invent command options or arguments.`;

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function sanitizeName(raw, fallback = 'customcmd') {
  const name = String(raw || '')
    .trim()
    .replace(/^\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return /^[a-z0-9_-]{1,32}$/.test(name) ? name : fallback;
}

function uniqueName(name, existing = []) {
  const taken = new Set((existing || []).map((n) => String(n).toLowerCase()));
  if (!taken.has(name)) return name;
  for (let i = 2; i < 100; i += 1) {
    const suffix = `_${i}`;
    const candidate = `${name.slice(0, 32 - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${name.slice(0, 23)}_${Date.now().toString(36)}`;
}

function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const withoutFence = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = withoutFence.indexOf('{');
  const end = withoutFence.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(withoutFence.slice(start, end + 1));
  } catch {
    return null;
  }
}

function parseAiDraft(text, existingNames) {
  const obj = extractJson(text);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const response = cleanText(obj.response, 2000);
  if (!response) return null;
  const rawName = cleanText(obj.name, 40);
  if (!rawName) return null;
  const name = uniqueName(sanitizeName(rawName), existingNames);
  const description = cleanText(obj.description, 100) || `/${name} command.`;
  const ephemeral = obj.ephemeral === true || obj.ephemeral === 'true';
  return { name, description, response, ephemeral };
}

/* ------------------------------------------------------------------ provider */

async function askModel(prompt, existingNames = []) {
  const base = (process.env.AI_TEXT_URL || 'https://text.pollinations.ai').replace(/\/+$/, '');
  const timeoutMs = Number(process.env.AI_TIMEOUT_MS) || 20000;
  const existingLine = existingNames.length
    ? `Existing command names (avoid reusing these): ${existingNames.join(', ')}`
    : '';
  const system = `${SYSTEM_PROMPT}\n${existingLine}`;
  const user = `User description:\n${prompt}\n\nReturn ONLY the JSON object.`;

  let res;
  if (process.env.AI_API_KEY) {
    const model = process.env.AI_MODEL || 'openai';
    try {
      res = await fetch(`${base}/openai`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.AI_API_KEY}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          max_tokens: 700,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(`AI service unreachable (${err.message})`);
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`AI service error (${res.status})`);
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return data?.choices?.[0]?.message?.content || data?.choices?.[0]?.text || text;
  }

  const model = process.env.AI_MODEL || 'openai-fast';
  const url = `${base}/${encodeURIComponent(`${system}\n\n${user}`)}?model=${encodeURIComponent(model)}`;
  try {
    res = await fetch(url, { headers: { Accept: 'text/plain' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new Error(`AI service unreachable (${err.message})`);
  }
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 402 || res.status === 429) throw new Error('AI service is rate-limited right now');
    throw new Error(`AI service error (${res.status})`);
  }
  const head = text.slice(0, 400).toLowerCase();
  if (head.includes('free limit reached') || head.includes('rate limit') || head.includes('invalid model')) {
    throw new Error('AI service is rate-limited right now');
  }
  return text;
}

/* ------------------------------------------------------- offline smart draft */

const NAME_RULES = [
  [/\bcoin\s*flip\b|\bflip(?:ping)?\s+a\s+coin\b/, 'coinflip'],
  [/\broll(?:ing)?\s+(?:a\s+|the\s+)?(?:dice|die|number)\b|\bdice\b/, 'roll'],
  [/\brules?\b/, 'rules'],
  [/\bwelcome\b/, 'welcome'],
  [/\bgreet(?:ing|s)?\b|\bhello\b/, 'hello'],
  [/\bhelp\b|\bcommands?\s+list\b/, 'help'],
  [/\bping\b|\buptime\b/, 'ping'],
  [/\bjoke\b|\bfunny\b/, 'joke'],
  [/\bserver\s*(?:info|information)\b|\babout\s+(?:the\s+|this\s+)?server\b|\bserver\s+details\b/, 'serverinfo'],
  [/\bmembers?\s*(?:count|number)\b|\bhow many members\b/, 'membercount'],
  [/\buser\s*(?:info|information)\b|\bprofile\b/, 'userinfo'],
  [/\binvite\b|\bserver\s+link\b/, 'invite'],
  [/\blinks?\b|\bsocials?\b/, 'links'],
  [/\bstats?\b|\bstatistics\b/, 'stats'],
  [/\bannounce(?:ment)?\b/, 'announce'],
  [/\bpoll\b|\bvote\b/, 'poll'],
  [/\bverify\b|\bverification\b/, 'verify'],
  [/\btip\b|\badvice\b|\bquote\b/, 'quote'],
  [/\bthanks?\b|\bthank you\b/, 'thanks'],
  [/\bbye\b|\bgoodbye\b/, 'goodbye'],
  [/\brandom\s+number\b|\bnumber\b/, 'randomnumber'],
];

const STOP_WORDS = new Set([
  'make','create','add','build','write','generate','give','want','please','a','an','the','command','cmd','slash',
  'that','which','to','for','when','someone','somebody','user','users','anyone','uses','types','use','type','it',
  'will','should','would','can','could','and','or','of','in','on','with','me','my','our','this','is','are','be',
  'do','does','show','shows','showing','display','displays','says','say','saying','reply','replies','respond',
  'responds','send','sends','output','outputs','tell','tells','everyone','them','their','then','just','only','if',
  'so','we','i','you','your','bot','custom','new','simple',
]);

function localName(description, existingNames) {
  const explicitSlash = description.match(/\/([a-zA-Z][a-zA-Z0-9_-]{1,31})\b/);
  if (explicitSlash) return uniqueName(sanitizeName(explicitSlash[1]), existingNames);
  const explicitNamed = description.match(/\b(?:command|cmd)\s+(?:named|called)\s+["']?([a-zA-Z][a-zA-Z0-9_-]{1,31})["']?/i)
    || description.match(/\b(?:named|called)\s+["']?([a-zA-Z][a-zA-Z0-9_-]{1,31})["']?/i);
  if (explicitNamed) return uniqueName(sanitizeName(explicitNamed[1]), existingNames);

  const lower = description.toLowerCase();
  for (const [pattern, name] of NAME_RULES) {
    if (pattern.test(lower)) return uniqueName(name, existingNames);
  }

  const stripped = lower
    .replace(/^(?:please\s+)?(?:make|create|add|build|write|generate)\s+(?:me\s+)?(?:a|an)?\s*(?:custom\s+)?(?:(?:slash|discord)\s+)?(?:command|cmd)\s*/i, '')
    .replace(/^(?:that|which|to|for|when\s+(?:someone|a\s+user|users?)\s+(?:uses?|types?)[^a-z0-9]+)\s*/i, '');
  const words = (stripped.match(/[a-z0-9]+/g) || []).filter((w) => !STOP_WORDS.has(w) && w.length > 1);
  if (words.length) {
    const base = sanitizeName(words.slice(0, 2).join('_'), 'customcmd').slice(0, 32).replace(/_+$/, '') || 'customcmd';
    if (/^[a-z0-9_-]{1,32}$/.test(base)) return uniqueName(base, existingNames);
  }
  return uniqueName('customcmd', existingNames);
}

function localDescription(description, name) {
  let text = description
    .replace(/^(?:please\s+)?(?:make|create|add|build|write|generate)\s+(?:me\s+)?(?:a|an|the)?\s*(?:custom\s+)?(?:(?:slash|discord)\s+)?(?:command|cmd)\s*/i, '')
    .replace(/^(?:that|which|to|for)\s+/i, '')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text.length < 3) text = `Runs the /${name} command.`;
  if (text.length > 100) text = `${text.slice(0, 97).replace(/\s+\S*$/, '')}…`;
  const first = text.charAt(0).toUpperCase();
  text = first + text.slice(1);
  if (!/[.!?]$/.test(text)) text += '.';
  return text.slice(0, 100);
}

function localResponse(description, name) {
  const lower = description.toLowerCase();
  let raw = '';

  const quoted = description.match(/["“]([^"”]{2,500})["”]/) || description.match(/'([^']{4,500})'/);
  if (quoted) raw = quoted[1].trim();

  const colon = description.match(/:\s*(.+)$/s);
  if (!raw && colon && colon[1].trim().length >= 2) raw = colon[1].trim();

  if (!raw) {
    const phrase = description.match(
      /\b(?:says?|saying|repl(?:y|ies|ied)|responds?|responding|outputs?|sends?|shows?|displays?|tells?\s+(?:the\s+)?(?:user|them|everyone|caller|me)|message(?:\s+is)?|text(?:\s+is)?)\s*(?:with|that|:)?\s*(.+)$/is,
    );
    if (phrase) raw = phrase[1].trim();
  }

  if (raw) {
    raw = raw.replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim();
    if (raw) return raw.slice(0, 2000);
  }

  if (/\bcoin\s*flip\b|\bflip(?:ping)?\s+a\s+coin\b/.test(lower)) {
    return '🪙 {user} flipped a coin! **Heads** — edit this message if you want a different result.';
  }
  if (/\broll(?:ing)?\s+(?:a\s+|the\s+)?(?:dice|die)\b|\bdice\b/.test(lower)) {
    return '🎲 {user} rolled the dice and got **4**! Edit this message if you want different numbers.';
  }
  if (/\brules?\b/.test(lower)) {
    return '📜 **{server} rules**\n1. Be respectful to everyone.\n2. No spam or self-promotion.\n3. Follow Discord Terms of Service.\n\n(Edit this message with your real rules.)';
  }
  if (/\bwelcome\b|\bgreet(?:ing|s)?\b/.test(lower)) {
    return 'Hello {user}, welcome to **{server}**! We now have {membercount} members. 👋';
  }
  if (/\bhello\b|hi\b/.test(lower)) return 'Hello {user}! 👋';
  if (/\bhelp\b/.test(lower)) return 'Need help, {username}? Ask a moderator or check the server rules.';
  if (/\bping\b/.test(lower)) return 'Pong! 🏓';
  if (/\bjoke\b|\bfunny\b/.test(lower)) return 'Why did {username} bring a ladder to Discord? To reach the top of the leaderboard! 😄';
  if (/\bserver\s*(?:info|information)\b|\babouts?\s+(?:the\s+|this\s+)?server\b/.test(lower)) {
    return '**{server}** has {membercount} members. Welcome, {user}!';
  }
  if (/\bmembers?\s*(?:count|number)\b|\bhow many members\b/.test(lower)) {
    return '**{server}** currently has {membercount} members.';
  }
  if (/\buser\s*(?:info|information)\b|\bprofile\b/.test(lower)) {
    return 'You are {user} (`{username}`).';
  }
  if (/\binvite\b|\bserver\s+link\b/.test(lower)) return 'Join our server: *(add your invite link here)*';
  if (/\bannounce(?:ment)?\b/.test(lower)) return '📢 **Announcement:** *(edit this message)*';
  if (/\bpoll\b|\bvote\b/.test(lower)) return '📊 **Poll:** React below to vote — *(edit this message with your options)*';
  if (/\bthanks?\b|\bthank you\b/.test(lower)) return 'You are welcome, {user}! 💙';
  if (/\bbye\b|\bgoodbye\b/.test(lower)) return 'Goodbye, {user}! See you soon. 👋';

  const summary = localDescription(description, name).replace(/\s+/g, ' ');
  return `Hi {user} — here's the /${name} response for {server}. (Edit this text to customize it.)\n\n${summary}`.slice(0, 2000);
}

export function fallbackDraft(description, existingNames = []) {
  const prompt = String(description || '').trim();
  const name = localName(prompt, existingNames);
  const desc = localDescription(prompt, name);
  const response = localResponse(prompt, name);
  const ephemeral = /\b(?:only\s+(?:i|me|the caller|the user)\s+can\s+see|private|hidden|ephemeral|secret)\b/i.test(prompt);
  return { name, description: desc, response, ephemeral };
}

/* --------------------------------------------------------------- public API */

export async function generateCommandDraft(description, { existingNames = [], ask = askModel } = {}) {
  const prompt = String(description || '').trim().slice(0, 1500);
  if (prompt.length < 3) throw new Error('Describe what you want the command to do (at least a few words).');
  try {
    const text = await ask(prompt, existingNames);
    const draft = parseAiDraft(text, existingNames);
    if (!draft) throw new Error('AI returned an unusable draft');
    return { draft, source: 'ai' };
  } catch (err) {
    return {
      draft: fallbackDraft(prompt, existingNames),
      source: 'fallback',
      note: err && err.message ? err.message : 'AI unavailable',
    };
  }
}
