import { one, json, tx } from './db.js';
import { healthClient, NotLinked, NeedsReconnect } from './google.js';
import { addDays, pad, cleanDay, DEFAULT_PROFILE, DEFAULT_SETTINGS } from './data.js';

const running = new Set();
const civ = d => ({ date: { year: +d.slice(0, 4), month: +d.slice(5, 7), day: +d.slice(8, 10) }, time: { hours: 0, minutes: 0, seconds: 0, nanos: 0 } });
const dk = d => d && d.year ? `${d.year}-${pad(d.month)}-${pad(d.day)}` : null;
const n = v => v == null ? null : +v;

// Minutes per heart-rate zone from a rollup value, read defensively (field names are not fully documented).
export function zoneMinutes(obj) {
  const out = {};
  const walk = o => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    const zt = Object.entries(o).find(([, v]) => typeof v === 'string' && /^(LIGHT|MODERATE|VIGOROUS|PEAK)$/.test(v));
    if (zt) {
      const du = Object.entries(o).find(([k, v]) => k !== zt[0] && /dur|min|sec|millis|time|sum/i.test(k) && (typeof v === 'number' || (typeof v === 'string' && /^[\d.]+s?$/.test(v))));
      if (du) {
        const raw = String(du[1]); let m = parseFloat(raw);
        if (raw.endsWith('s') || /sec/i.test(du[0])) m /= 60; else if (/millis/i.test(du[0])) m /= 60000;
        out[zt[1]] = (out[zt[1]] || 0) + m;
      }
    }
    Object.values(o).forEach(walk);
  };
  walk(obj);
  return out;
}

// Pulls the last 35 days from Google Health and merges them into the user's stored days.
export async function syncUser(userId, end) {
  if (running.has(userId)) throw new Error('A sync is already running.');
  running.add(userId);
  try {
    const { gh, listAll } = healthClient(userId);
    const user = await one('SELECT profile, settings FROM users WHERE id = ?', [userId]);
    const profile = { ...DEFAULT_PROFILE, ...json(user.profile) };
    const settings = { ...DEFAULT_SETTINGS, ...json(user.settings) };
    const start = addDays(end, -34);
    const got = {};
    const put = (k, o) => { if (k) got[k] = Object.assign(got[k] || {}, o); };
    const daily = (type, field, map) => async () => (await listAll(type, `${type.replace(/-/g, '_')}.date >= "${start}"`)).forEach(p => { const x = p[field]; if (x) put(dk(x.date), map(x)); });
    const roll = type => gh(`/dataTypes/${type}/dataPoints:dailyRollUp`, { range: { start: civ(start), end: civ(addDays(end, 1)) }, windowSizeDays: 1, pageSize: 90 });
    const debug = {};
    const jobs = {
      profile: async () => { const p = await gh('/profile'); if (p.age) profile.age = p.age; },
      hrv: daily('daily-heart-rate-variability', 'dailyHeartRateVariability', x => ({ hrv: n(x.averageHeartRateVariabilityMilliseconds) })),
      'resting HR': daily('daily-resting-heart-rate', 'dailyRestingHeartRate', x => ({ rhr: n(x.beatsPerMinute) })),
      'breathing rate': daily('daily-respiratory-rate', 'dailyRespiratoryRate', x => ({ br: n(x.breathsPerMinute) })),
      SpO2: daily('daily-oxygen-saturation', 'dailyOxygenSaturation', x => ({ spo2: n(x.averagePercentage) })),
      'skin temp': daily('daily-sleep-temperature-derivations', 'dailySleepTemperatureDerivations', x => ({ temp: x.baselineTemperatureCelsius != null ? Math.round((x.nightlyTemperatureCelsius - x.baselineTemperatureCelsius) * 100) / 100 : null })),
      'VO2 max': daily('daily-vo2-max', 'dailyVo2Max', x => ({ vo2: x.vo2Max })),
      sleep: async () => {
        const best = {};
        (await listAll('sleep', `sleep.interval.civil_end_time >= "${start}T00:00:00"`, 25)).forEach(p => {
          const s = p.sleep; if (!s || s.metadata?.nap || s.metadata?.mainSleep === false) return;
          const iv = s.interval || {}, sm = s.summary || {};
          const k = dk(iv.civilEndTime?.date) || (iv.endTime && new Date(iv.endTime).toISOString().slice(0, 10));
          const asleep = n(sm.minutesAsleep); if (!k || asleep == null) return;
          if (best[k] && best[k].asleep >= asleep) return;
          let st;
          if (iv.civilStartTime?.time) st = (iv.civilStartTime.time.hours || 0) * 60 + (iv.civilStartTime.time.minutes || 0);
          else if (iv.startTime) { const t = new Date(iv.startTime); st = t.getUTCHours() * 60 + t.getUTCMinutes(); }
          if (st != null && st < 720) st += 1440;
          const stg = {}; (sm.stagesSummary || []).forEach(x => stg[x.type] = n(x.minutes));
          const inBed = n(sm.minutesInSleepPeriod);
          best[k] = { asleep, inBed, eff: inBed ? Math.round(asleep / inBed * 100) : null, start: st ?? null, deep: stg.DEEP ?? null, light: stg.LIGHT ?? null, rem: stg.REM ?? null, wake: stg.AWAKE ?? n(sm.minutesAwake) };
        });
        Object.entries(best).forEach(([k, v]) => put(k, v));
      },
      steps: async () => (await roll('steps')).rollupDataPoints?.forEach(r => put(dk(r.civilStartTime?.date), { steps: n(r.steps?.countSum) })),
      'heart-rate zones': async () => {
        const j = await roll('time-in-heart-rate-zone'); debug.zones = (j.rollupDataPoints || []).slice(0, 2);
        (j.rollupDataPoints || []).forEach(r => { const z = zoneMinutes(r); if (Object.keys(z).length) put(dk(r.civilStartTime?.date), { fat: Math.round(z.MODERATE || 0), cardio: Math.round(z.VIGOROUS || 0), peak: Math.round(z.PEAK || 0) }); });
      },
      weight: async () => { const w = (await listAll('weight', `weight.sample_time.physical_time >= "${addDays(end, -365)}T00:00:00Z"`, 1))[0]?.weight; if (w?.weightGrams) profile.weight = Math.round(w.weightGrams / 100) / 10; },
      height: async () => { const h = (await listAll('height', 'height.sample_time.physical_time >= "2000-01-01T00:00:00Z"', 1))[0]?.height; if (h?.heightMillimeters) profile.height = Math.round(n(h.heightMillimeters) / 10); },
    };
    const failed = [];
    for (const [name, fn] of Object.entries(jobs)) {
      try { await fn(); }
      catch (e) {
        if (e instanceof NotLinked || e instanceof NeedsReconnect) throw e;
        failed.push(name); debug[name] = e.message;
      }
    }

    await tx(async t => {
      // Switching from sample data to real data starts clean.
      if (settings.sample) {
        await t.run('DELETE FROM days WHERE user_id = ?', [userId]);
        await t.run('DELETE FROM journal WHERE user_id = ?', [userId]);
        settings.sample = false;
      }
      const existing = {};
      for (const r of await t.q('SELECT date, data FROM days WHERE user_id = ? AND date >= ?', [userId, addDays(end, -40)])) existing[r.date] = json(r.data);
      for (const [k, v] of Object.entries(got)) {
        const merged = cleanDay({ ...existing[k], ...v });
        if (merged) await t.run('INSERT INTO days (user_id, date, data) VALUES (?, ?, ?) ON CONFLICT(user_id, date) DO UPDATE SET data = excluded.data', [userId, k, JSON.stringify(merged)]);
      }
      await t.run('DELETE FROM days WHERE user_id = ? AND date < ?', [userId, addDays(end, -180)]);
      await t.run('UPDATE users SET profile = ?, settings = ?, last_sync = ?, sync_debug = ? WHERE id = ?',
        [JSON.stringify(profile), JSON.stringify(settings), Date.now(), JSON.stringify(debug), userId]);
    });
    return { failed, days: Object.keys(got).length };
  } finally {
    running.delete(userId);
  }
}
