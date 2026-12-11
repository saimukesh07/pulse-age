import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { q, run, json, tx } from './db.js';
import { config, googleConfigured } from './config.js';
import { requireUser, requireCsrf, destroySession } from './sessions.js';
import { healthStatus, revoke, NotLinked, NeedsReconnect } from './google.js';
import { syncUser } from './sync.js';
import { loadSample } from './sample.js';
import { isDate, clientToday, cleanDay, cleanJournal, cleanProfile, cleanSettings, DEFAULT_PROFILE, DEFAULT_SETTINGS } from './data.js';

export const api = Router();

// Public: what the sign-in screen can offer.
api.get('/config', (req, res) => res.json({ google: googleConfigured(), demo: config.allowDemo }));

api.use(requireUser, requireCsrf);

const UPSERT = table => `INSERT INTO ${table} (user_id, date, data) VALUES (?, ?, ?) ON CONFLICT(user_id, date) DO UPDATE SET data = excluded.data`;
async function userData(userId) {
  const days = {}, journal = {};
  for (const r of await q('SELECT date, data FROM days WHERE user_id = ?', [userId])) days[r.date] = json(r.data);
  for (const r of await q('SELECT date, data FROM journal WHERE user_id = ?', [userId])) journal[r.date] = json(r.data);
  return { days, journal };
}

api.get('/me', async (req, res) => {
  const u = req.user;
  res.json({
    user: { name: u.name, email: u.email, picture: u.picture, guest: u.isDemo },
    csrf: req.session.csrf,
    health: u.isDemo ? { connected: false, missingScopes: 0 } : await healthStatus(u.id),
  });
});

api.get('/data', async (req, res) => {
  const u = req.user;
  res.json({
    profile: { ...DEFAULT_PROFILE, ...json(u.profile) },
    settings: { ...DEFAULT_SETTINGS, ...json(u.settings) },
    ...await userData(u.id), lastSync: u.lastSync, debug: json(u.syncDebug, null),
  });
});

api.put('/profile', async (req, res) => {
  const p = cleanProfile(req.body || {}, { ...DEFAULT_PROFILE, ...json(req.user.profile) });
  await run('UPDATE users SET profile = ? WHERE id = ?', [JSON.stringify(p), req.user.id]);
  res.json({ profile: p });
});

api.put('/settings', async (req, res) => {
  const s = cleanSettings(req.body || {}, { ...DEFAULT_SETTINGS, ...json(req.user.settings) });
  await run('UPDATE users SET settings = ? WHERE id = ?', [JSON.stringify(s), req.user.id]);
  res.json({ settings: s });
});

api.put('/journal/:date', async (req, res) => {
  if (!isDate(req.params.date)) return res.status(400).json({ error: 'Invalid date.' });
  const j = cleanJournal(req.body);
  await run(UPSERT('journal'), [req.user.id, req.params.date, JSON.stringify(j)]);
  res.json({ journal: j });
});

const syncLimit = rateLimit({ windowMs: 60_000, limit: 4, keyGenerator: req => `u${req.user.id}`, message: { error: 'Too many syncs. Wait a minute.' } });
api.post('/sync', syncLimit, async (req, res) => {
  if (req.user.isDemo) return res.status(400).json({ error: 'Guest accounts use sample data. Sign in with Google to sync your Fitbit.' });
  try {
    res.json(await syncUser(req.user.id, clientToday(req.body?.today)));
  } catch (e) {
    if (e instanceof NotLinked) return res.status(409).json({ error: e.message, code: 'not_linked' });
    if (e instanceof NeedsReconnect) return res.status(409).json({ error: e.message, code: 'reconnect' });
    console.warn('Sync failed:', e.message);
    res.status(502).json({ error: e.message || 'Sync failed.' });
  }
});

api.post('/sample', async (req, res) => {
  await loadSample(req.user.id, clientToday(req.body?.today));
  res.json({ ok: true });
});

api.get('/export', async (req, res) => {
  const u = req.user;
  res.setHeader('Content-Disposition', `attachment; filename="pulse-age-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({ app: 'pulse-age', version: 2, profile: json(u.profile), settings: { wake: json(u.settings).wake }, ...await userData(u.id) });
});

api.post('/import', async (req, res) => {
  const b = req.body || {};
  if (typeof b.days !== 'object' && typeof b.journal !== 'object') return res.status(400).json({ error: 'That file is not a Pulse Age backup.' });
  let nd = 0, nj = 0;
  await tx(async t => {
    for (const [k, v] of Object.entries(b.days || {}).slice(0, 2000)) { const c = isDate(k) && cleanDay(v); if (c) { await t.run(UPSERT('days'), [req.user.id, k, JSON.stringify(c)]); nd++; } }
    for (const [k, v] of Object.entries(b.journal || {}).slice(0, 2000)) { if (isDate(k)) { await t.run(UPSERT('journal'), [req.user.id, k, JSON.stringify(cleanJournal(v))]); nj++; } }
    if (b.profile) await t.run('UPDATE users SET profile = ? WHERE id = ?', [JSON.stringify(cleanProfile(b.profile, { ...DEFAULT_PROFILE, ...json(req.user.profile) })), req.user.id]);
  });
  res.json({ days: nd, journal: nj });
});

api.delete('/data', async (req, res) => {
  await tx(async t => {
    await t.run('DELETE FROM days WHERE user_id = ?', [req.user.id]);
    await t.run('DELETE FROM journal WHERE user_id = ?', [req.user.id]);
    await t.run('UPDATE users SET last_sync = NULL, sync_debug = NULL, settings = ? WHERE id = ?',
      [JSON.stringify({ ...DEFAULT_SETTINGS, ...json(req.user.settings), sample: false }), req.user.id]);
  });
  res.json({ ok: true });
});

// Deletes the account, all its data and revokes Google access.
api.delete('/account', async (req, res) => {
  await revoke(req.user.id);
  await run('DELETE FROM users WHERE id = ?', [req.user.id]);
  await destroySession(req, res);
  res.json({ ok: true });
});
