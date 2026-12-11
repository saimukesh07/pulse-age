import { db, json, tx } from './db.js';
import { addDays, DEFAULT_SETTINGS } from './data.js';

// Writes 60 days of realistic sample data for a user (replacing their days and journal).
export function loadSample(userId, end) {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const g = () => (rnd() + rnd() + rnd() - 1.5) * 1.4;
  const days = {}, journal = {};
  for (let i = 59; i >= 0; i--) {
    const k = addDays(end, -i), yk = addDays(k, -1);
    journal[k] = { alcohol: rnd() < 0.18, caffeine: rnd() < 0.3, screens: rnd() < 0.5, meditate: rnd() < 0.35, stress: rnd() < 0.25 };
    const hadDrink = journal[yk]?.alcohol;
    const asleep = Math.round(420 + g() * 35 - (hadDrink ? 25 : 0));
    const d = {
      hrv: Math.round(58 * Math.exp(g() * 0.12) * (hadDrink ? 0.82 : 1) * (1 + (59 - i) * 0.001)),
      rhr: Math.round(56 + g() * 1.8 + (hadDrink ? 3 : 0)),
      asleep, inBed: asleep + Math.round(30 + rnd() * 25), eff: Math.round(88 + g() * 3),
      start: Math.round(1380 + g() * 30), deep: Math.round(asleep * (0.16 + g() * 0.02)), rem: Math.round(asleep * (0.22 + g() * 0.02)), wake: Math.round(35 + rnd() * 25),
      br: Math.round((15 + g() * 0.4) * 10) / 10, spo2: Math.round((96.8 + g() * 0.5) * 10) / 10, temp: Math.round(g() * 0.25 * 10) / 10,
      steps: Math.round(8500 + g() * 2800), fat: Math.round(40 + g() * 25), cardio: Math.round(Math.max(0, 12 + g() * 14)), peak: Math.round(Math.max(0, 2 + g() * 4)),
    };
    if (i % 7 === 0) d.vo2 = 48;
    d.light = d.asleep - d.deep - d.rem;
    days[k] = d;
  }
  const settings = { ...DEFAULT_SETTINGS, ...json(db.prepare('SELECT settings FROM users WHERE id = ?').get(userId)?.settings), sample: true };
  tx(() => {
    db.prepare('DELETE FROM days WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM journal WHERE user_id = ?').run(userId);
    const d = db.prepare('INSERT INTO days (user_id, date, data) VALUES (?, ?, ?)');
    const j = db.prepare('INSERT INTO journal (user_id, date, data) VALUES (?, ?, ?)');
    for (const [k, v] of Object.entries(days)) d.run(userId, k, JSON.stringify(v));
    for (const [k, v] of Object.entries(journal)) j.run(userId, k, JSON.stringify(v));
    db.prepare('UPDATE users SET profile = ?, settings = ?, last_sync = ? WHERE id = ?')
      .run(JSON.stringify({ age: 28, sex: 'male', height: 175, weight: 72 }), JSON.stringify(settings), Date.now(), userId);
  });
}
