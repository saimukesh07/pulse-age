// Shared date helpers and input validation.
export const pad = n => String(n).padStart(2, '0');
export const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
export const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const utcToday = () => new Date().toISOString().slice(0, 10);

// The browser sends its local date; accept it only if it is within a day of the server's.
export function clientToday(v) {
  const t = utcToday();
  return isDate(v) && v >= addDays(t, -1) && v <= addDays(t, 1) ? v : t;
}

const DAY_FIELDS = ['hrv', 'rhr', 'br', 'spo2', 'temp', 'vo2', 'asleep', 'inBed', 'eff', 'start', 'deep', 'light', 'rem', 'wake', 'steps', 'fat', 'cardio', 'peak'];
const finite = v => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e7) ? v : null;
const parseVo2 = v => {
  if (typeof v === 'number') return finite(v);
  const m = String(v ?? '').match(/[\d.]+/g);
  return m ? finite(m.map(Number).reduce((a, b) => a + b, 0) / m.length) : null;
};

export function cleanDay(o) {
  if (!o || typeof o !== 'object') return null;
  const out = {};
  for (const k of DAY_FIELDS) {
    const v = k === 'vo2' ? parseVo2(o[k]) : finite(o[k]);
    if (v !== null) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

export const HABITS = ['alcohol', 'caffeine', 'screens', 'stress', 'meditate', 'latemeal', 'stretch'];
export function cleanJournal(o) {
  if (!o || typeof o !== 'object') return {};
  const out = {};
  for (const h of HABITS) if (typeof o[h] === 'boolean') out[h] = o[h];
  return out;
}

export function cleanProfile(o, prev = {}) {
  const p = { ...prev };
  const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 10) / 10 : undefined; };
  if (o.age !== undefined) p.age = num(o.age, 13, 120) ?? p.age;
  if (o.height !== undefined) p.height = num(o.height, 80, 250) ?? p.height;
  if (o.weight !== undefined) p.weight = num(o.weight, 20, 400) ?? p.weight;
  if (o.sex === 'male' || o.sex === 'female') p.sex = o.sex;
  return p;
}

export function cleanSettings(o, prev = {}) {
  const s = { ...prev };
  if (typeof o.wake === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(o.wake)) s.wake = o.wake;
  return s;
}

export const DEFAULT_PROFILE = { age: 30, sex: 'male', height: 175, weight: 72 };
export const DEFAULT_SETTINGS = { wake: '07:00', sample: false };
