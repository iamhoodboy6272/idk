import crypto from 'node:crypto';
import { getState } from './store.js';

export const SESSION_COOKIE = 'dv_session';
export const OAUTH_COOKIE = 'dv_oauth';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored) return false;
  const [scheme, salt, hash] = String(stored).split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export function signToken(payload, ttlMs) {
  const secret = getState().sessionSecret || '';
  const body = { ...payload, exp: Date.now() + ttlMs };
  const raw = Buffer.from(JSON.stringify(body)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('base64url');
  return `${raw}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [raw, sig] = token.split('.');
  if (!raw || !sig) return null;
  const secret = getState().sessionSecret || '';
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const body = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!body.exp || body.exp < Date.now()) return null;
    return body;
  } catch {
    return null;
  }
}

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[key] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

export function setCookie(res, name, value, { maxAge, secure = false } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax', 'HttpOnly'];
  if (maxAge !== undefined) parts.push(`Max-Age=${Math.floor(maxAge / 1000)}`);
  if (secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function issueSession(req, res) {
  const token = signToken({ role: 'owner' }, SESSION_TTL_MS);
  setCookie(res, SESSION_COOKIE, token, { maxAge: SESSION_TTL_MS, secure: Boolean(req.secure) });
  return token;
}

export function clearSession(req, res) {
  setCookie(res, SESSION_COOKIE, '', { maxAge: 0, secure: Boolean(req.secure) });
}

export function isOwner(req) {
  if (!getState().owner) return false;
  const cookies = parseCookies(req);
  const payload = verifyToken(cookies[SESSION_COOKIE]);
  return Boolean(payload && payload.role === 'owner');
}

export function requireOwner(req, res, next) {
  if (!isOwner(req)) return res.status(401).json({ error: 'Owner login required.' });
  return next();
}

/* --- login throttling (per IP, in memory) --- */
const attempts = new Map();
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 10 * 60 * 1000;

export function checkLoginThrottle(ip) {
  const key = String(ip || 'unknown');
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < Date.now()) return { blocked: false, retryAfter: 0 };
  if (entry.count >= MAX_ATTEMPTS) {
    return { blocked: true, retryAfter: Math.ceil((entry.resetAt - Date.now()) / 1000) };
  }
  return { blocked: false, retryAfter: 0 };
}

export function recordLoginFailure(ip) {
  const key = String(ip || 'unknown');
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < Date.now()) {
    attempts.set(key, { count: 1, resetAt: Date.now() + WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(ip) {
  attempts.delete(String(ip || 'unknown'));
}
