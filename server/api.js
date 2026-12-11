import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { db, json, tx } from './db.js';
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

api.get('/me', (req, res) => {
  const u = req.user;
  res.json({
    user: { name: u.name, email: u.email, picture: u.picture, guest: u.isDemo },
    csrf: req.session.csrf,
    health: u.isDemo ? { connected: false, missingScopes: 0 } : healthStatus(u.id),
  });
});

api.get('/data', (req, res) => {
  const u = req.user;
  const days = {}, journal = {};
  for (const r of db.prepare('SELECT date, data FROM days WHERE user_id = ?').all(u.id)) days[r.date] = json(r.data);
  for (const r of db.prepare('SELECT date, data FROM journal WHERE user_id = ?').all(u.id)) journal[r.date] = json(r.data);
  res.json({
    profile: { ...DEFAULT_PROFILE, ...json(u.profile) },
    settings: { ...DEFAULT_SETTINGS, ...json(u.settings) },
    days, journal, lastSync: u.lastSync, debug: json(u.syncDebug, null),
  });
});

api.put('/profile', (req, res) => {
  const p = cleanProfile(req.body || {}, { ...DEFAULT_PROFILE, ...json(req.user.profile) });
  db.prepare('UPDATE users SET profile = ? WHERE id = ?').run(JSON.stringify(p), req.user.id);
  res.json({ profile: p });
});

api.put('/settings', (req, res) => {
  const s = cleanSettings(req.body || {}, { ...DEFAULT_SETTINGS, ...json(req.user.settings) });
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(s), req.user.id);
  res.json({ settings: s });
});

api.put('/journal/:date', (req, res) => {
  if (!isDate(req.params.date)) return res.status(400).json({ error: 'Invalid date.' });
  const j = cleanJournal(req.body);
  db.prepare('INSERT INTO journal (user_id, date, data) VALUES (?, ?, ?) ON CONFLICT(user_id, date) DO UPDATE SET data = excluded.data')
    .run(req.user.id, req.params.date, JSON.stringify(j));
  res.json({ journal: j });
});

const syncLimit = rateLimit({ windowMs: 60_000, limit: 4, keyGenerator: req => `u${req.user.id}`, message: { error: 'Too many syncs. Wait a minute.' } });
api.post('/sync', syncLimit, async (req, res) => {
  if (req.user.isDemo) return res.status(400).json({ error: 'Guest accounts use sample data. Sign in with Google to sync your Fitbit.' });
  try {
    const r = await syncUser(req.user.id, clientToday(req.body?.today));
    res.json(r);
  } catch (e) {
    if (e instanceof NotLinked) return res.status(409).json({ error: e.message, code: 'not_linked' });
    if (e instanceof NeedsReconnect) return res.status(409).json({ error: e.message, code: 'reconnect' });
    console.warn('Sync failed:', e.message);
    res.status(502).json({ error: e.message || 'Sync failed.' });
  }
});

api.post('/sample', (req, res) => {
  loadSample(req.user.id, clientToday(req.body?.today));
  res.json({ ok: true });
});

api.get('/export', (req, res) => {
  const u = req.user, days = {}, journal = {};
  for (const r of db.prepare('SELECT date, data FROM days WHERE user_id = ?').all(u.id)) days[r.date] = json(r.data);
  for (const r of db.prepare('SELECT date, data FROM journal WHERE user_id = ?').all(u.id)) journal[r.date] = json(r.data);
  res.setHeader('Content-Disposition', `attachment; filename="pulse-age-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({ app: 'pulse-age', version: 2, profile: json(u.profile), settings: { wake: json(u.settings).wake }, days, journal });
});

api.post('/import', (req, res) => {
  const b = req.body || {};
  if (typeof b.days !== 'object' && typeof b.journal !== 'object') return res.status(400).json({ error: 'That file is not a Pulse Age backup.' });
  let nd = 0, nj = 0;
  tx(() => {
    const d = db.prepare('INSERT INTO days (user_id, date, data) VALUES (?, ?, ?) ON CONFLICT(user_id, date) DO UPDATE SET data = excluded.data');
    const j = db.prepare('INSERT INTO journal (user_id, date, data) VALUES (?, ?, ?) ON CONFLICT(user_id, date) DO UPDATE SET data = excluded.data');
    for (const [k, v] of Object.entries(b.days || {}).slice(0, 2000)) { const c = isDate(k) && cleanDay(v); if (c) { d.run(req.user.id, k, JSON.stringify(c)); nd++; } }
    for (const [k, v] of Object.entries(b.journal || {}).slice(0, 2000)) { if (isDate(k)) { j.run(req.user.id, k, JSON.stringify(cleanJournal(v))); nj++; } }
    if (b.profile) db.prepare('UPDATE users SET profile = ? WHERE id = ?').run(JSON.stringify(cleanProfile(b.profile, { ...DEFAULT_PROFILE, ...json(req.user.profile) })), req.user.id);
  });
  res.json({ days: nd, journal: nj });
});

api.delete('/data', (req, res) => {
  tx(() => {
    db.prepare('DELETE FROM days WHERE user_id = ?').run(req.user.id);
    db.prepare('DELETE FROM journal WHERE user_id = ?').run(req.user.id);
    db.prepare('UPDATE users SET last_sync = NULL, sync_debug = NULL, settings = ? WHERE id = ?')
      .run(JSON.stringify({ ...DEFAULT_SETTINGS, ...json(req.user.settings), sample: false }), req.user.id);
  });
  res.json({ ok: true });
});

// Deletes the account, all its data and revokes Google access.
api.delete('/account', async (req, res) => {
  await revoke(req.user.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
  destroySession(req, res);
  res.json({ ok: true });
});
