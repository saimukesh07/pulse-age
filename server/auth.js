import { Router } from 'express';
import { db } from './db.js';
import { config, googleConfigured } from './config.js';
import { randomToken, safeEqual } from './crypto.js';
import { authUrl, exchangeCode, saveTokens, healthStatus } from './google.js';
import { createSession, destroySession, readCookie, setCookie, clearCookie, requireUser, requireCsrf } from './sessions.js';
import { loadSample } from './sample.js';
import { clientToday } from './data.js';

export const auth = Router();
const OAUTH_COOKIE = config.secureCookies ? '__Host-pa_oauth' : 'pa_oauth';
const pending = new Map(); // state -> { verifier, exp }
const fail = (res, code) => res.redirect(303, `/?error=${encodeURIComponent(code)}`);

auth.get('/google', (req, res) => {
  if (!googleConfigured()) return fail(res, 'not_configured');
  for (const [k, v] of pending) if (v.exp < Date.now()) pending.delete(k);
  if (pending.size > 5000) return fail(res, 'busy');
  const state = randomToken(24), verifier = randomToken(48);
  pending.set(state, { verifier, exp: Date.now() + 10 * 60 * 1000 });
  // Binds the sign-in to this browser, so a stolen callback URL can't log someone else in.
  setCookie(res, OAUTH_COOKIE, state, 10 * 60 * 1000);
  res.redirect(303, authUrl({ state, verifier, consent: req.query.consent === '1' }));
});

auth.get('/google/callback', async (req, res) => {
  const { state, code, error } = req.query;
  const cookieState = readCookie(req, OAUTH_COOKIE);
  clearCookie(res, OAUTH_COOKIE);
  if (error) return fail(res, error === 'access_denied' ? 'denied' : 'google_error');
  const p = typeof state === 'string' && pending.get(state);
  if (!p || p.exp < Date.now() || !cookieState || !safeEqual(cookieState, state) || typeof code !== 'string') return fail(res, 'state');
  pending.delete(state);

  let result;
  try { result = await exchangeCode(code, p.verifier); }
  catch (e) { console.warn('OAuth exchange failed:', e.message); return fail(res, 'google_error'); }
  const { tokens, claims } = result;
  const email = String(claims.email || '').toLowerCase();
  if (!claims.sub || !email || claims.email_verified === false) return fail(res, 'unverified');
  if (config.allowedEmails.length && !config.allowedEmails.includes(email)) return fail(res, 'not_allowed');

  let user = db.prepare('SELECT id FROM users WHERE google_sub = ?').get(claims.sub);
  if (user) {
    db.prepare('UPDATE users SET email = ?, name = ?, picture = ? WHERE id = ?').run(email, claims.name || email, claims.picture || null, user.id);
  } else {
    const r = db.prepare('INSERT INTO users (google_sub, email, name, picture, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(claims.sub, email, claims.name || email, claims.picture || null, Date.now());
    user = { id: Number(r.lastInsertRowid) };
  }
  saveTokens(user.id, tokens);
  // Google only returns a refresh token on explicit consent; ask once more if we still have none.
  if (!healthStatus(user.id).connected) return res.redirect(303, '/auth/google?consent=1');
  createSession(res, user.id, req);
  res.redirect(303, '/');
});

// Try the app with sample data, no Google account needed (disabled in production by default).
auth.post('/demo', (req, res) => {
  if (!config.allowDemo) return res.status(404).json({ error: 'Not available.' });
  const r = db.prepare('INSERT INTO users (email, name, is_demo, created_at) VALUES (?, ?, 1, ?)').run(null, 'Guest', Date.now());
  const id = Number(r.lastInsertRowid);
  loadSample(id, clientToday(req.body?.today));
  createSession(res, id, req);
  res.json({ ok: true });
});

auth.post('/logout', requireUser, requireCsrf, (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});
