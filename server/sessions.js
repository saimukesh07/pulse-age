import { one, run } from './db.js';
import { config } from './config.js';
import { randomToken, sha256, safeEqual } from './crypto.js';

// Opaque random session IDs in an HttpOnly cookie; only their SHA-256 hash is stored.
export const COOKIE = config.secureCookies ? '__Host-pa_sid' : 'pa_sid';
const DAY = 24 * 3600 * 1000;

const cookieOpts = maxAgeMs => [
  'Path=/', 'HttpOnly', 'SameSite=Lax', config.secureCookies ? 'Secure' : '', `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
].filter(Boolean).join('; ');

export function setCookie(res, name, value, maxAgeMs) {
  const prev = res.getHeader('Set-Cookie') || [];
  res.setHeader('Set-Cookie', [...[].concat(prev), `${name}=${value}; ${cookieOpts(maxAgeMs)}`]);
}
export const clearCookie = (res, name) => setCookie(res, name, '', 0);

export function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export async function createSession(res, userId, oldReq) {
  // Rotate: drop any session the browser already had, so a planted ID can never be upgraded.
  const old = oldReq && readCookie(oldReq, COOKIE);
  if (old) await run('DELETE FROM sessions WHERE id_hash = ?', [sha256(old)]);
  const id = randomToken(32), now = Date.now();
  await run('INSERT INTO sessions (id_hash, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    [sha256(id), userId, randomToken(24), now, now + config.sessionDays * DAY]);
  setCookie(res, COOKIE, id, config.sessionDays * DAY);
}

export async function destroySession(req, res) {
  const id = readCookie(req, COOKIE);
  if (id) await run('DELETE FROM sessions WHERE id_hash = ?', [sha256(id)]);
  clearCookie(res, COOKIE);
}

// Attaches req.user and req.session when the cookie is valid. Sliding 30-day expiry.
export async function loadSession(req, res, next) {
  const id = readCookie(req, COOKIE);
  if (id) {
    const s = await one(`SELECT s.id_hash, s.csrf, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id_hash = ? AND s.expires_at > ?`, [sha256(id), Date.now()]);
    if (s) {
      req.session = { idHash: s.id_hash, csrf: s.csrf };
      req.user = { id: s.id, email: s.email, name: s.name, picture: s.picture, isDemo: !!s.is_demo, profile: s.profile, settings: s.settings, lastSync: s.last_sync, syncDebug: s.sync_debug };
      if (s.expires_at - Date.now() < (config.sessionDays / 2) * DAY) {
        await run('UPDATE sessions SET expires_at = ? WHERE id_hash = ?', [Date.now() + config.sessionDays * DAY, s.id_hash]);
        setCookie(res, COOKIE, id, config.sessionDays * DAY);
      }
    }
  }
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  next();
}

// Double protection for state-changing requests: SameSite cookie + per-session token header.
export function requireCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!req.session || !safeEqual(req.get('x-csrf-token') || '', req.session.csrf)) {
    return res.status(403).json({ error: 'Security check failed. Reload the page and try again.' });
  }
  next();
}

// Reject cross-site form posts outright.
export function checkOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const o = req.get('origin');
  if (o && o !== config.origin) return res.status(403).json({ error: 'Cross-site request blocked.' });
  next();
}
