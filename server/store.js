import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

/** Optional owner credentials supplied via Settings environment variables, used only on first boot. */
function ownerFromEnv() {
  const hash = String(process.env.OWNER_PASSWORD_HASH || '').trim();
  if (/^scrypt:[0-9a-f]{16,}:[0-9a-f]{64,}$/.test(hash)) {
    return { passwordHash: hash, createdAt: new Date().toISOString(), source: 'env' };
  }
  const password = String(process.env.OWNER_PASSWORD || '');
  if (password.length >= 8) {
    return { passwordHash: hashPassword(password), createdAt: new Date().toISOString(), source: 'env' };
  }
  return null;
}

function blankState() {
  return {
    version: 1,
    owner: null,
    sessionSecret: null,
    vaultKey: null,
    panelToken: null,
    commandsSyncedAt: null,
    config: {
      botToken: '',
      clientId: '',
      clientSecret: '',
      redirectUri: '',
      publicUrl: '',
      autoStart: true,
      panelEnabled: true,
      panelTitle: 'Server Verification',
      panelMessage:
        'Click the button below to verify with Discord. Verified members are added to the private member list and can be invited to our servers automatically.',
    },
    verified: [],
    commands: [],
  };
}

let state = null;

function readFromDisk() {
  if (!fs.existsSync(DATA_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function merge(base, loaded) {
  if (!loaded || typeof loaded !== 'object') return base;
  return {
    ...base,
    ...loaded,
    config: { ...base.config, ...(loaded.config || {}) },
    verified: Array.isArray(loaded.verified) ? loaded.verified : [],
    commands: Array.isArray(loaded.commands) ? loaded.commands : [],
  };
}

export function getState() {
  if (!state) state = merge(blankState(), readFromDisk());
  return state;
}

export function save() {
  const s = getState();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DATA_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}

/** Replaces the in-memory state with a restored backup and writes it to disk. */
export function replaceState(next) {
  state = merge(blankState(), next || {});
  save();
  return state;
}

/** Generates the session secret, token vault key and panel token on first run. */
export function ensureSecrets() {
  const s = getState();
  let changed = false;
  if (!s.sessionSecret && process.env.SESSION_SECRET) {
    s.sessionSecret = process.env.SESSION_SECRET;
    changed = true;
  }
  if (!s.sessionSecret) {
    s.sessionSecret = crypto.randomBytes(32).toString('hex');
    changed = true;
  }
  if (!s.vaultKey) {
    s.vaultKey = crypto.randomBytes(32).toString('base64');
    changed = true;
  }
  if (!s.panelToken) {
    s.panelToken = crypto.randomBytes(12).toString('base64url');
    changed = true;
  }
  if (!s.owner) {
    const owner = ownerFromEnv();
    if (owner) {
      s.owner = owner;
      changed = true;
    }
  }
  if (changed) save();
  return s;
}

function vaultKey() {
  return Buffer.from(getState().vaultKey || '', 'base64');
}

/** AES-256-GCM encryption used for OAuth access/refresh tokens at rest. */
export function encryptSecret(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', vaultKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptSecret(payload) {
  if (!payload) return '';
  try {
    const [version, iv, tag, data] = String(payload).split('.');
    if (version !== 'v1' || !iv || !tag || !data) return '';
    const decipher = crypto.createDecipheriv('aes-256-gcm', vaultKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}
