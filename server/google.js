import crypto from 'node:crypto';
import { db } from './db.js';
import { config } from './config.js';
import { encrypt, decrypt } from './crypto.js';

export const HEALTH_SCOPES = ['activity_and_fitness', 'health_metrics_and_measurements', 'sleep', 'profile']
  .map(s => `https://www.googleapis.com/auth/googlehealth.${s}.readonly`);
export const LOGIN_SCOPES = ['openid', 'email', 'profile'];

export class NotLinked extends Error { constructor() { super('Your Google account is not linked to Google Health yet. Open the Google Health / Fitbit app, sign in with this Google account, then sync again.'); } }
export class NeedsReconnect extends Error {}

// ---------- OAuth (authorization code + PKCE, server side) ----------
export function authUrl({ state, verifier, consent }) {
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: config.google.redirectUri,
    response_type: 'code',
    scope: [...LOGIN_SCOPES, ...HEALTH_SCOPES].join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: consent ? 'consent select_account' : 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenRequest(params) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.google.clientId, client_secret: config.google.clientSecret, ...params }),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, ...j };
}

export async function exchangeCode(code, verifier) {
  const j = await tokenRequest({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: config.google.redirectUri });
  if (!j.ok || !j.id_token) throw new Error(j.error_description || j.error || 'Token exchange failed');
  // The ID token came straight from Google's token endpoint over TLS, so its claims can be read
  // without a signature check (OIDC Core 3.1.3.7); audience, issuer and expiry are still verified.
  const claims = JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url').toString());
  if (claims.aud !== config.google.clientId) throw new Error('ID token audience mismatch');
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)) throw new Error('ID token issuer mismatch');
  if (claims.exp * 1000 < Date.now()) throw new Error('ID token expired');
  return { tokens: j, claims };
}

export function saveTokens(userId, { access_token, expires_in, refresh_token, scope }) {
  const row = db.prepare('SELECT user_id FROM google_tokens WHERE user_id = ?').get(userId);
  const exp = Date.now() + (Number(expires_in) || 3600) * 1000;
  if (!row) {
    db.prepare('INSERT INTO google_tokens (user_id, refresh_enc, access_enc, access_exp, scope) VALUES (?, ?, ?, ?, ?)')
      .run(userId, refresh_token ? encrypt(refresh_token) : null, encrypt(access_token), exp, scope || '');
  } else {
    db.prepare(`UPDATE google_tokens SET access_enc = ?, access_exp = ?, scope = COALESCE(?, scope)
      ${refresh_token ? ', refresh_enc = ?' : ''} WHERE user_id = ?`)
      .run(...[encrypt(access_token), exp, scope || null, ...(refresh_token ? [encrypt(refresh_token)] : []), userId]);
  }
}

export function healthStatus(userId) {
  const t = db.prepare('SELECT refresh_enc, scope FROM google_tokens WHERE user_id = ?').get(userId);
  const granted = new Set((t?.scope || '').split(' '));
  return { connected: Boolean(t?.refresh_enc), missingScopes: HEALTH_SCOPES.filter(s => !granted.has(s)).length };
}

export async function revoke(userId) {
  const t = db.prepare('SELECT refresh_enc FROM google_tokens WHERE user_id = ?').get(userId);
  if (t?.refresh_enc) {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: decrypt(t.refresh_enc) }), signal: AbortSignal.timeout(10000),
    }).catch(() => {});
  }
  db.prepare('DELETE FROM google_tokens WHERE user_id = ?').run(userId);
}

async function accessToken(userId) {
  const t = db.prepare('SELECT * FROM google_tokens WHERE user_id = ?').get(userId);
  if (!t?.refresh_enc) throw new NeedsReconnect('Google Health is not connected. Sign out and sign in with Google again.');
  if (t.access_enc && t.access_exp > Date.now() + 60000) return decrypt(t.access_enc);
  const j = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decrypt(t.refresh_enc) });
  if (!j.ok) {
    if (j.error === 'invalid_grant') {
      db.prepare('DELETE FROM google_tokens WHERE user_id = ?').run(userId);
      throw new NeedsReconnect('Google access was revoked or has expired. Sign out and sign in with Google again.');
    }
    throw new Error('Could not refresh Google access. Try again in a minute.');
  }
  saveTokens(userId, j);
  return j.access_token;
}

// ---------- Google Health API client ----------
const GH = 'https://health.googleapis.com/v4/users/me';
export function healthClient(userId) {
  async function gh(path, body) {
    let token = await accessToken(userId);
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(GH + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000),
      });
      if (r.ok) return r.json();
      if (r.status === 429 || r.status === 503 || r.status === 504) { await new Promise(ok => setTimeout(ok, 1500 * 2 ** attempt)); continue; }
      const j = await r.json().catch(() => ({}));
      if (r.status === 401 && attempt === 0) {
        db.prepare('UPDATE google_tokens SET access_exp = 0 WHERE user_id = ?').run(userId);
        token = await accessToken(userId); continue;
      }
      if (j.error?.details?.some(d => d.reason === 'ACCOUNT_NOT_LINKED')) throw new NotLinked();
      throw new Error(j.error?.message || `HTTP ${r.status}`);
    }
    throw new Error('Google Health is busy; try again in a minute.');
  }
  async function listAll(type, filter, pageSize = 100) {
    let out = [], token = '';
    for (let i = 0; i < 12; i++) {
      const q = new URLSearchParams({ filter, pageSize }); if (token) q.set('pageToken', token);
      const j = await gh(`/dataTypes/${type}/dataPoints?${q}`);
      out = out.concat(j.dataPoints || []); token = j.nextPageToken;
      if (!token) break;
    }
    return out;
  }
  return { gh, listAll };
}
