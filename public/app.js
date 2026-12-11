// Pulse Age frontend. Data lives on the server; scores are computed here from the stored days.

// ---------- state ----------
let S = null;          // { profile, settings, days, journal, lastSync, debug }
let ME = null;         // { user, csrf, health }
let syncing = false;

// ---------- helpers ----------
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ds = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ds(new Date(y, m - 1, d + n)); };
const today = () => ds(new Date());
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const sd = a => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)) : null; };
const num = v => (v === null || v === undefined || v === '' || isNaN(+v)) ? null : +v;
const fmt = (v, d = 0) => v === null || v === undefined || isNaN(v) ? '–' : (+v).toFixed(d);
const hm = min => min == null ? '–' : `${Math.floor(min / 60)}h ${pad(Math.round(min % 60))}m`;
const shortDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
const toast = msg => { const t = $('#toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => t.style.display = 'none', 4000); };
const dayKeys = () => Object.keys(S.days).sort();
const D = k => S.days[k] || {};
const range = (end, n) => Array.from({ length: n }, (_, i) => addDays(end, i - n + 1));
const vals = (keys, f) => keys.map(k => num(f(D(k)))).filter(v => v !== null);

// ---------- API ----------
class AuthError extends Error {}
async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && ME?.csrf) headers['X-CSRF-Token'] = ME.csrf;
  const r = await fetch(path, { method, headers, credentials: 'same-origin', body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { showLogin(); throw new AuthError('Your session ended. Please sign in again.'); }
  if (!r.ok) { const e = new Error(j.error || `Request failed (${r.status})`); e.code = j.code; throw e; }
  return j;
}

// ---------- scoring ----------
// Strain 0–21: log-shaped load from heart-rate-zone minutes plus steps.
function strain(k) {
  const d = D(k);
  if (d.fat == null && d.steps == null) return null;
  const load = (d.fat || 0) * 1 + (d.cardio || 0) * 2.5 + (d.peak || 0) * 4.5 + (d.steps || 0) / 1000 * 1.5;
  return Math.round(21 * (1 - Math.exp(-load / 180)) * 10) / 10;
}
// Sleep need (minutes) for the night ending on day k.
function sleepNeed(k) {
  let need = 465;
  const st = strain(addDays(k, -1));
  if (st != null && st > 12) need += (st - 12) * 6;
  const debt = range(addDays(k, -1), 3).map(x => D(x).asleep).filter(v => v != null).map(a => Math.max(0, 465 - a));
  if (debt.length) need += mean(debt) * 0.5;
  return Math.round(need);
}
function sleepPerf(k) { const a = D(k).asleep; return a == null ? null : Math.round(clamp(a / sleepNeed(k) * 100, 0, 100)); }
// Recovery 1–99 from today vs your own 30-day baseline.
function recovery(k) {
  const d = D(k); const prior = range(addDays(k, -1), 30);
  const hv = vals(prior, x => x.hrv && Math.log(x.hrv)), rv = vals(prior, x => x.rhr);
  const sp = sleepPerf(k);
  let comp = 0, w = 0;
  if (d.hrv && hv.length >= 4) { comp += 0.5 * clamp((Math.log(d.hrv) - mean(hv)) / Math.max(sd(hv), 0.08), -2.5, 2.5); w += 0.5; }
  if (d.rhr && rv.length >= 4) { comp += 0.25 * clamp((mean(rv) - d.rhr) / Math.max(sd(rv), 1.5), -2.5, 2.5); w += 0.25; }
  if (sp != null) { comp += 0.25 * clamp((sp - 85) / 15, -2.5, 1); w += 0.25; }
  if (w < 0.5) return null;
  comp = comp / w;
  const bv = vals(prior, x => x.br);
  if (d.br && bv.length >= 4 && Math.abs(d.br - mean(bv)) > 1.5) comp -= 0.3;
  if (d.temp != null && Math.abs(d.temp) > 0.6) comp -= 0.4;
  return Math.round(clamp(100 / (1 + Math.exp(-1.3 * comp)), 1, 99));
}
const level = r => r == null ? null : r >= 67 ? { t: 'High', c: 'var(--good)' } : r >= 34 ? { t: 'Moderate', c: 'var(--warn)' } : { t: 'Low', c: 'var(--bad)' };

// Biological age estimate from a trailing window; returns breakdown.
function bioAge(end, win = 30) {
  const p = S.profile, age = +p.age, male = p.sex !== 'female';
  const keys = range(end, win);
  const items = [];
  const add = (name, years, basis) => items.push({ name, years: Math.round(years * 10) / 10, basis });
  const vo2 = mean(vals(keys, x => x.vo2));
  if (vo2 != null) {
    const fitAge = male ? (60 - vo2) / 0.4 : (50.5 - vo2) / 0.37;
    add('Cardio fitness (VO₂ max)', clamp(0.4 * (fitAge - age), -8, 8), `VO₂ max ${fmt(vo2, 1)}; typical for your age ${fmt(male ? 60 - 0.4 * age : 50.5 - 0.37 * age, 1)}`);
  }
  const hrv = mean(vals(keys, x => x.hrv));
  if (hrv != null) {
    const hrvAge = (4.3 - Math.log(hrv)) / 0.02;
    add('Heart-rate variability', clamp(0.2 * (hrvAge - age), -4, 4), `Avg ${fmt(hrv)} ms; typical for your age ${fmt(Math.exp(4.3 - 0.02 * age))} ms`);
  }
  const rhr = mean(vals(keys, x => x.rhr));
  if (rhr != null) add('Resting heart rate', clamp((rhr - 62) * 0.25, -3, 5), `Avg ${fmt(rhr)} bpm (62 bpm counts as neutral)`);
  const sl = vals(keys, x => x.asleep);
  if (sl.length >= 5) {
    const h = mean(sl) / 60;
    let y = h < 7 ? (7 - h) * 1.2 : h > 9 ? (h - 9) * 0.6 : -0.3;
    const s = sd(vals(keys, x => x.start));
    if (s != null) y += s > 60 ? 0.8 : s < 30 ? -0.3 : 0;
    add('Sleep duration and regularity', y, `Avg ${fmt(h, 1)} h asleep; bedtime varies ±${fmt(s)} min`);
  }
  const st = mean(vals(keys, x => x.steps));
  if (st != null) add('Daily steps', st < 4000 ? 2.5 : st < 7000 ? 1.2 : st < 10000 ? 0 : st < 12500 ? -0.8 : -1.2, `Avg ${Math.round(st).toLocaleString()} steps/day`);
  if (p.height && p.weight) {
    const bmi = p.weight / ((p.height / 100) ** 2);
    add('Body mass index', bmi > 25 ? Math.min((bmi - 25) * 0.4, 4) : bmi < 18.5 ? 1 : 0, `BMI ${fmt(bmi, 1)}`);
  }
  if (!items.length || !age) return null;
  const delta = clamp(items.reduce((a, b) => a + b.years, 0), -15, 15);
  return { age, bio: Math.round((age + delta) * 10) / 10, delta: Math.round(delta * 10) / 10, items };
}

// ---------- actions ----------
async function loadData() { S = await api('GET', '/api/data'); }

async function syncNow({ quiet = false } = {}) {
  if (syncing || !ME || ME.user.guest) return;
  syncing = true; renderChrome();
  try {
    const r = await api('POST', '/api/sync', { today: today() });
    await loadData();
    if (!quiet || r.failed.length) toast(r.failed.length ? `Synced. Not available from your device: ${r.failed.join(', ')}.` : 'Synced the last 35 days from Google Health.');
  } catch (e) {
    if (!(e instanceof AuthError)) toast(e.message);
    if (e.code === 'reconnect') ME.health.connected = false;
  } finally { syncing = false; render(); }
}

function confirmDialog(title, text, okLabel = 'Confirm') {
  const dlg = $('#confirm');
  $('#cfTitle').textContent = title; $('#cfText').textContent = text; $('#cfOk').textContent = okLabel;
  return new Promise(ok => { dlg.onclose = () => ok(dlg.returnValue === 'ok'); dlg.returnValue = ''; dlg.showModal(); });
}

async function signOut() {
  try { await api('POST', '/auth/logout'); } catch {}
  ME = null; S = null; boot();
}

// ---------- views ----------
const latestKey = () => { const ks = dayKeys().filter(k => k <= today()); for (let i = ks.length - 1; i >= 0; i--) if (D(ks[i]).asleep != null || D(ks[i]).hrv != null) return ks[i]; return ks[ks.length - 1]; };
const gauge = (value, min, max, labels, ref) => {
  const p = v => clamp((v - min) / (max - min) * 100, 0, 100);
  return `<div class="gauge"><div class="track"><div class="ticks"></div><div class="fillbar" style="width:${p(value)}%"></div>${ref != null ? `<div class="needle ref" style="left:${p(ref)}%" title="Reference"></div>` : ''}<div class="needle" style="left:${p(value)}%"></div></div><div class="scale">${labels.map(l => `<span>${esc(l)}</span>`).join('')}</div></div>`;
};
const stat = (v, label) => `<div class="stat"><b>${v}</b><span>${label}</span></div>`;
const emptyState = () => `<div class="card empty"><svg class="logo" viewBox="0 0 512 512" aria-hidden="true"><path d="M60 260h90l34-80 48 160 44-120 26 40h150"/></svg><h2>No data yet</h2>
  <p class="sub">${ME.user.guest ? 'Load sample data to look around.' : 'Sync your Fitbit data from Google Health, or load sample data to look around.'}</p>
  <div class="row" style="justify-content:center">${ME.user.guest ? '' : `<button class="btn primary" data-act="sync">Sync now</button>`}<button class="btn" data-act="sample">Load sample data</button></div></div>`;

function renderBanner() {
  let html = '';
  if (ME.user.guest) html = `<div class="banner"><span>You're using a guest account with sample data. It is deleted after 24 hours.</span><a class="btn primary" href="/auth/google">Sign in with Google</a></div>`;
  else if (!ME.health.connected) html = `<div class="banner"><span>Google Health access is missing or expired, so syncing is paused.</span><a class="btn primary" href="/auth/google?consent=1">Reconnect Google</a></div>`;
  else if (ME.health.missingScopes) html = `<div class="banner"><span>Some health permissions weren't granted, so parts of your data may be missing.</span><a class="btn" href="/auth/google?consent=1">Grant access</a></div>`;
  else if (S.settings.sample) html = `<div class="banner"><span>You're looking at sample data. Syncing replaces it with your own.</span><button class="btn primary" data-act="sync">Sync my Fitbit</button></div>`;
  $('#banner').innerHTML = html;
}

function renderToday() {
  const k = latestKey(); if (!k) { $('#todayBody').innerHTML = emptyState(); return; }
  const d = D(k), r = recovery(k), lv = level(r), sp = sleepPerf(k), need = sleepNeed(k);
  const yk = addDays(k, -1), st = strain(k) ?? strain(yk);
  const target = r == null ? '10–14' : r >= 67 ? '14–18' : r >= 34 ? '10–14' : 'under 10';
  const advice = r == null ? 'Wear your tracker to sleep so tomorrow has a full score.' : r >= 67 ? 'Your body is primed. A hard session or long workout is well supported today.' : r >= 34 ? 'Train at a moderate effort. Keep intensity steady and prioritise tonight’s sleep.' : 'Your system is under strain. Choose light movement, hydrate, and get to bed early.';
  const nextNeed = Math.round(465 + Math.max(0, (st || 0) - 12) * 6 + Math.max(0, need - (d.asleep || need)) * 0.5);
  const [wh, wm] = S.settings.wake.split(':').map(Number); const bed = ((wh * 60 + wm - nextNeed - 15) % 1440 + 1440) % 1440;
  const ba = bioAge(k);
  $('#todayBody').innerHTML = `<div class="grid two">
   <div class="card"><div class="cardhead"><div><h2>Recovery</h2><p class="sub">${esc(shortDate(k))} · vs your last 30 days</p></div>${lv ? `<span class="badge"><i class="dot" style="background:${lv.c}"></i>${lv.t}</span>` : ''}</div>
     <div class="hero">${fmt(r)}<span class="unit">%</span></div>
     ${r != null ? gauge(r, 0, 100, ['0', '33', '66', '100']) : ''}
     <div class="stats">${stat(fmt(d.hrv), 'HRV ms')}${stat(fmt(d.rhr), 'Resting HR')}${stat(fmt(d.br, 1), 'Breaths/min')}${stat(fmt(d.spo2, 1), 'SpO₂ %')}${stat(d.temp == null ? '–' : (d.temp > 0 ? '+' : '') + fmt(d.temp, 1), 'Skin temp °C')}</div>
     <div class="tip"><b>Today:</b> ${advice} Target strain <b>${target}</b>.</div></div>
   <div class="card"><h2>Strain</h2><p class="sub">${st === strain(k) ? 'Today so far' : 'Yesterday'} · 0–21 from heart-rate zones and steps</p>
     <div class="hero">${fmt(st, 1)}</div>${st != null ? gauge(st, 0, 21, ['0', '7', '14', '21']) : ''}
     <div class="stats">${stat(d.steps != null ? Math.round(d.steps).toLocaleString() : D(yk).steps != null ? Math.round(D(yk).steps).toLocaleString() : '–', 'Steps')}${stat(fmt(d.cardio ?? D(yk).cardio), 'Cardio min')}${stat(fmt(d.peak ?? D(yk).peak), 'Peak min')}</div></div>
   <div class="card"><h2>Sleep</h2><p class="sub">Last night · need was ${hm(need)}</p>
     <div class="row"><div class="hero">${fmt(sp)}<span class="unit">%</span></div><span class="sub" style="margin:0">${hm(d.asleep)} asleep</span></div>${sp != null ? gauge(sp, 0, 100, ['0', '50', '85', '100']) : ''}
     <div class="tip">Tonight you need about <b>${hm(nextNeed)}</b>. To wake at ${esc(S.settings.wake)}, be in bed by <b>${pad(Math.floor(bed / 60))}:${pad(bed % 60)}</b>.</div></div>
   <div class="card"><h2>Biological age</h2><p class="sub">30-day estimate · orange needle is you, black is your real age</p>
     ${ba ? `<div class="row"><div class="hero">${fmt(ba.bio, 1)}<span class="unit">years</span></div><span class="badge">${ba.delta <= 0 ? '' : '+'}${fmt(ba.delta, 1)} vs real age ${ba.age}</span></div>${gauge(ba.bio, ba.age - 15, ba.age + 15, [ba.age - 15, ba.age, ba.age + 15], ba.age)}<button class="btn" data-go="age" style="margin-top:12px">See what drives it</button>` : '<p class="sub">Needs at least a few days of data and your age in Settings.</p>'}</div>
  </div>`;
}

function renderSleep() {
  const k = latestKey(); if (!k) { $('#sleepBody').innerHTML = emptyState(); return; }
  const d = D(k), keys = range(k, 14);
  const stg = [['Deep', 'deep', '--s1'], ['Light', 'light', '--s2'], ['REM', 'rem', '--s3'], ['Awake', 'wake', '--s4']];
  const tot = stg.reduce((a, s) => a + (d[s[1]] || 0), 0);
  const avg = f => mean(vals(range(k, 30), f));
  const sds = sd(vals(range(k, 30), x => x.start));
  $('#sleepBody').innerHTML = `<div class="grid two">
   <div class="card"><h2>Last night</h2><p class="sub">${esc(shortDate(k))} · ${hm(d.asleep)} asleep of ${hm(d.inBed)} in bed · efficiency ${fmt(d.eff)}%</p>
    ${tot ? `<div class="stages" role="img" aria-label="Sleep stages">${stg.map(s => d[s[1]] ? `<i style="flex:${d[s[1]]};background:var(${s[2]})" title="${s[0]} ${hm(d[s[1]])}"></i>` : '').join('')}</div>
    <table><tr><th>Stage</th><th class="n">Time</th><th class="n">Share</th><th class="n">30-day avg</th></tr>${stg.map(s => `<tr><td><span class="legend"><span><i style="background:var(${s[2]})"></i>${s[0]}</span></span></td><td class="n">${hm(d[s[1]])}</td><td class="n">${tot ? fmt(d[s[1]] / tot * 100) : '–'}%</td><td class="n">${hm(avg(x => x[s[1]]))}</td></tr>`).join('')}</table>` : '<p class="sub">Stage data not available for this night.</p>'}
   </div>
   <div class="card"><h2>Consistency</h2><p class="sub">Regular bedtimes are one of the strongest levers on recovery.</p>
    <div class="stats">${stat(hm(avg(x => x.asleep)), 'Avg asleep (30d)')}${stat(`±${fmt(sds)} min`, 'Bedtime spread')}${stat(`${fmt(avg(x => x.eff))}%`, 'Avg efficiency')}</div>
    <div class="tip">${sds == null ? 'Not enough nights yet.' : sds < 30 ? 'Very consistent bedtime. Keep it up.' : sds < 60 ? 'Fairly consistent. Narrowing to ±30 min usually lifts HRV.' : 'Your bedtime moves a lot. Pick a fixed window and hold it for two weeks.'}</div></div>
   <div class="card span"><h2>Last 14 nights</h2><p class="sub">Time in each stage</p>
    <div class="legend">${stg.map(s => `<span><i style="background:var(${s[2]})"></i>${s[0]}</span>`).join('')}</div>
    <div class="fig" id="slFig"><svg></svg><div class="tt"></div></div></div></div>`;
  stackChart($('#slFig'), keys, stg);
}

function renderAge() {
  const k = latestKey(); const ba = k && bioAge(k);
  if (!ba) { $('#ageBody').innerHTML = emptyState(); return; }
  const top = ba.items.slice().sort((a, b) => b.years - a.years)[0];
  $('#ageBody').innerHTML = `<div class="grid">
   <div class="card"><h2>Your biological age is ${fmt(ba.bio, 1)}</h2><p class="sub">${ba.delta < 0 ? `${fmt(-ba.delta, 1)} years younger than` : ba.delta > 0 ? `${fmt(ba.delta, 1)} years older than` : 'The same as'} your real age of ${ba.age}, from your last 30 days.</p>
    ${gauge(ba.bio, ba.age - 15, ba.age + 15, [ba.age - 15, ba.age - 5, ba.age + 5, ba.age + 15], ba.age)}
    <table style="margin-top:16px"><tr><th>Factor</th><th>Based on</th><th class="n">Years</th></tr>${ba.items.map(i => `<tr><td>${esc(i.name)}</td><td class="note">${esc(i.basis)}</td><td class="n" style="font-weight:600;color:${i.years > 0 ? 'var(--bad)' : i.years < 0 ? 'var(--good)' : 'inherit'}">${i.years > 0 ? '+' : ''}${fmt(i.years, 1)}</td></tr>`).join('')}</table>
    ${top.years > 0 ? `<div class="tip"><b>Biggest lever:</b> ${esc(top.name)}. Improving the factor with the most added years moves the estimate fastest.</div>` : '<div class="tip">Every factor is neutral or helping you. Keep doing what you’re doing.</div>'}
    <p class="note" style="margin-top:12px">A wellness estimate built from published fitness-age relationships (VO₂ max, resting heart rate, HRV, sleep, activity, BMI). Not a medical test.</p></div>
   <div class="card"><h2>Trend</h2><p class="sub">Estimate recalculated each day from the previous 14 days</p><div class="fig" id="baFig"><svg></svg><div class="tt"></div></div></div></div>`;
  const keys = range(k, 45).filter(x => S.days[x]);
  lineChart($('#baFig'), keys, x => bioAge(x, 14)?.bio, v => `${fmt(v, 1)} yrs`, ba.age);
}

const METRICS = [
  ['Recovery', k => recovery(k), v => `${fmt(v)}%`],
  ['HRV', k => D(k).hrv, v => `${fmt(v)} ms`],
  ['Resting HR', k => D(k).rhr, v => `${fmt(v)} bpm`],
  ['Strain', k => strain(k), v => fmt(v, 1)],
  ['Sleep', k => D(k).asleep != null ? D(k).asleep / 60 : null, v => `${fmt(v, 1)} h`],
  ['Steps', k => D(k).steps, v => Math.round(v).toLocaleString()],
  ['Breathing', k => D(k).br, v => `${fmt(v, 1)}/min`],
];
let trM = 0, trR = 30;
function renderTrends() {
  $('#trMetric').innerHTML = METRICS.map((m, i) => `<button aria-pressed="${i === trM}" data-m="${i}">${m[0]}</button>`).join('');
  $('#trRange').innerHTML = [7, 30, 60, 90].map(n => `<button aria-pressed="${n === trR}" data-r="${n}">${n} days</button>`).join('');
  const k = latestKey(); const m = METRICS[trM];
  $('#trTitle').textContent = m[0];
  if (!k) { $('#trSub').textContent = 'No data yet.'; $('#trFig svg').innerHTML = ''; return; }
  const keys = range(k, trR).filter(x => S.days[x]);
  const v = keys.map(m[1]).filter(x => x != null);
  $('#trSub').textContent = v.length ? `Average ${m[2](mean(v))} · range ${m[2](Math.min(...v))} to ${m[2](Math.max(...v))}` : 'No values in this range.';
  lineChart($('#trFig'), keys, m[1], m[2], null);
}

const HABITS = [['alcohol', 'Drank alcohol'], ['caffeine', 'Caffeine after 2 pm'], ['screens', 'Screens in bed'], ['stress', 'Felt stressed'], ['meditate', 'Meditated or breathwork'], ['latemeal', 'Late heavy meal'], ['stretch', 'Stretched or mobility']];
function renderJournal() {
  const k = today(), j = S.journal[k] || {};
  const rows = HABITS.map(([id, label]) => {
    const yes = [], no = [];
    for (const [d, e] of Object.entries(S.journal)) { const r = recovery(addDays(d, 1)); if (r == null) continue; (e[id] ? yes : no).push(r); }
    if (yes.length < 3 || no.length < 3) return null;
    return { label, diff: mean(yes) - mean(no), n: yes.length };
  }).filter(Boolean).sort((a, b) => a.diff - b.diff);
  $('#journalBody').innerHTML = `<div class="grid two">
   <div class="card"><h2>Today’s journal</h2><p class="sub">${esc(shortDate(k))} · answer before bed; it’s matched to tomorrow’s recovery</p>
    ${HABITS.map(([id, label]) => `<label class="chk"><input type="checkbox" data-h="${id}" ${j[id] ? 'checked' : ''}>${label}</label>`).join('')}</div>
   <div class="card"><h2>What moves your recovery</h2><p class="sub">Next-day recovery when you did it vs when you didn’t (needs 3+ of each)</p>
    ${rows.length ? `<table><tr><th>Habit</th><th class="n">Effect</th><th class="n">Days</th></tr>${rows.map(r => `<tr><td>${r.label}</td><td class="n" style="font-weight:600;color:${r.diff < 0 ? 'var(--bad)' : 'var(--good)'}">${r.diff > 0 ? '+' : ''}${fmt(r.diff)} pts</td><td class="n">${r.n}</td></tr>`).join('')}</table>` : '<p class="sub">Keep logging for a week or two to see your patterns.</p>'}</div></div>`;
}

function renderSettings() {
  const s = S.settings, p = S.profile, u = ME.user, h = ME.health;
  const conn = u.guest ? ['var(--mute)', 'Guest account, no Google connection'] : h.connected ? ['var(--good)', 'Connected'] : ['var(--bad)', 'Not connected'];
  $('#settingsBody').innerHTML = `<div class="grid two">
   <div class="card"><h2>Account</h2><p class="sub">${u.guest ? 'Guest account. Sign in with Google to keep your data.' : `Signed in as ${esc(u.email)}`}</p>
    <div class="row">${u.guest ? '<a class="btn primary" href="/auth/google">Sign in with Google</a>' : ''}<button class="btn" data-act="logout">Sign out</button></div></div>
   <div class="card"><h2>Google Health</h2><p class="sub">Fitbit data comes through the Google Health API. The server keeps your access refreshed, so there's no need to sign in every hour.</p>
    <p class="status"><i class="dot" style="background:${conn[0]}"></i>${conn[1]}${S.lastSync && !s.sample ? ` · last sync ${esc(new Date(S.lastSync).toLocaleString())}` : ''}</p>
    ${u.guest ? '' : `<div class="row" style="margin-top:8px"><button class="btn primary" data-act="sync" ${syncing ? 'disabled' : ''}>${syncing ? 'Syncing…' : 'Sync now'}</button><a class="btn" href="/auth/google?consent=1">Reconnect</a>${S.debug && Object.keys(S.debug).length ? '<button class="btn" data-act="diag">Copy diagnostics</button>' : ''}</div>`}</div>
   <div class="card"><h2>Profile</h2><p class="sub">Age, height and weight fill in from Google Health on sync. Used for biological age.</p>
    <div class="fields"><div><label class="f" for="pAge">Age</label><input id="pAge" type="number" inputmode="numeric" min="13" max="120" value="${esc(p.age)}"></div>
    <div><label class="f" for="pSex">Sex</label><select id="pSex"><option value="male" ${p.sex !== 'female' ? 'selected' : ''}>Male</option><option value="female" ${p.sex === 'female' ? 'selected' : ''}>Female</option></select></div>
    <div><label class="f" for="pH">Height (cm)</label><input id="pH" type="number" inputmode="decimal" min="80" max="250" value="${esc(p.height)}"></div>
    <div><label class="f" for="pW">Weight (kg)</label><input id="pW" type="number" inputmode="decimal" min="20" max="400" value="${esc(p.weight)}"></div>
    <div><label class="f" for="wake">Usual wake time</label><input id="wake" type="time" value="${esc(s.wake)}"></div></div></div>
   <div class="card"><h2>Your data</h2><p class="sub">Stored on the Pulse Age server under your account. Export it any time.</p>
    <div class="row"><button class="btn" data-act="sample">Load sample data</button><a class="btn" href="/api/export" download>Export backup</a><label class="btn">Import backup<input type="file" accept="application/json" id="imp" hidden></label></div>
    <div class="row" style="margin-top:12px"><button class="btn danger-ghost" data-act="clear">Erase health data</button>${u.guest ? '' : '<button class="btn danger-ghost" data-act="delete">Delete account</button>'}</div></div></div>`;
}

// ---------- charts ----------
function lineChart(box, keys, f, fmtV, ref) {
  const svg = box.querySelector('svg'), tt = box.querySelector('.tt');
  const pts = keys.map(k => ({ k, v: num(f(k)) }));
  const draw = () => {
    const W = box.clientWidth, H = box.clientHeight, L = 40, B = 24, T = 8;
    if (W < 80 || H < 60) return; // hidden tab
    const vs = pts.filter(p => p.v != null).map(p => p.v);
    if (!vs.length) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="var(--mute)" font-size="14">No data in this range</text>`; return; }
    let lo = Math.min(...vs, ref ?? Infinity), hi = Math.max(...vs, ref ?? -Infinity); const padv = (hi - lo) * 0.12 || 1; lo -= padv; hi += padv;
    const x = i => L + (pts.length < 2 ? (W - L) / 2 : i * (W - L - 8) / (pts.length - 1)), y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const ticks = [lo + padv, (lo + hi) / 2, hi - padv];
    let d = '', on = false, area = '', first = null, last = null;
    pts.forEach((p, i) => { if (p.v == null) { on = false; return; } d += (on ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p.v).toFixed(1); on = true; if (first == null) first = i; last = i; });
    if (first != null) area = `M${x(first)},${H - B}` + pts.map((p, i) => p.v == null ? '' : `L${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('') + `L${x(last)},${H - B}Z`;
    const every = Math.ceil(pts.length / (W < 520 ? 4 : 7));
    svg.innerHTML = `<defs><linearGradient id="g${box.id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--acc)" stop-opacity=".22"/><stop offset="1" stop-color="var(--acc)" stop-opacity="0"/></linearGradient></defs>`
      + ticks.map(t => `<line x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${esc(fmtV(t).replace(/ .*/, ''))}</text>`).join('')
      + (ref != null ? `<line x1="${L}" x2="${W}" y1="${y(ref)}" y2="${y(ref)}" stroke="var(--ink)" stroke-dasharray="4 4"/><text x="${W}" y="${y(ref) - 6}" text-anchor="end" font-size="12" fill="var(--mute)">Real age ${ref}</text>` : '')
      + pts.map((p, i) => i % every === 0 ? `<text x="${x(i)}" y="${H - 4}" text-anchor="middle" font-size="12" fill="var(--mute)">${esc(shortDate(p.k))}</text>` : '').join('')
      + `<path d="${area}" fill="url(#g${box.id})"/><path d="${d}" fill="none" stroke="var(--acc)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`
      + (pts.length <= 31 ? pts.map((p, i) => p.v == null ? '' : `<circle cx="${x(i)}" cy="${y(p.v)}" r="3" fill="var(--card)" stroke="var(--acc)" stroke-width="2"/>`).join('') : '')
      + `<line class="xh" y1="${T}" y2="${H - B}" stroke="var(--mute)" visibility="hidden"/><rect x="${L}" y="0" width="${W - L}" height="${H}" fill="transparent"/>`;
    const xh = svg.querySelector('.xh');
    const move = e => {
      const r = svg.getBoundingClientRect(); const cx = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
      const i = clamp(Math.round((cx - L) / ((W - L - 8) / Math.max(1, pts.length - 1))), 0, pts.length - 1); const p = pts[i];
      xh.setAttribute('x1', x(i)); xh.setAttribute('x2', x(i)); xh.setAttribute('visibility', 'visible');
      tt.style.display = 'block'; tt.style.left = clamp(x(i), 60, W - 60) + 'px'; tt.style.top = (p.v == null ? H / 2 : y(p.v)) + 'px';
      tt.textContent = `${shortDate(p.k)}: ${p.v == null ? 'no data' : fmtV(p.v)}`;
    };
    const leave = () => { tt.style.display = 'none'; xh.setAttribute('visibility', 'hidden'); };
    svg.onmousemove = move; svg.ontouchstart = move; svg.ontouchmove = move; svg.onmouseleave = leave; svg.ontouchend = () => setTimeout(leave, 1500);
  };
  if (box._ro) box._ro.disconnect(); box._ro = new ResizeObserver(draw); box._ro.observe(box);
}
function stackChart(box, keys, stg) {
  const svg = box.querySelector('svg'), tt = box.querySelector('.tt');
  const draw = () => {
    const W = box.clientWidth, H = box.clientHeight, L = 34, B = 24, T = 6;
    if (W < 80 || H < 60) return;
    const tot = keys.map(k => stg.reduce((a, s) => a + (D(k)[s[1]] || 0), 0)); const mx = Math.max(600, ...tot);
    const bw = (W - L) / keys.length, y = m => T + (1 - m / mx) * (H - T - B);
    let out = [0, 240, 480].map(m => `<line x1="${L}" x2="${W}" y1="${y(m)}" y2="${y(m)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(m) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${m / 60}h</text>`).join('');
    keys.forEach((k, i) => {
      let acc = 0; const d = D(k); const x0 = L + i * bw + 2, w = Math.max(2, bw - 4);
      stg.forEach(s => { const v = d[s[1]] || 0; if (!v) return; const y1 = y(acc + v), h = y(acc) - y1; out += `<rect x="${x0}" y="${y1}" width="${w}" height="${Math.max(0, h - 2)}" rx="2" fill="var(${s[2]})"/>`; acc += v; });
      if (i % Math.ceil(keys.length / (W < 520 ? 4 : 7)) === 0) out += `<text x="${x0 + w / 2}" y="${H - 4}" text-anchor="middle" font-size="12" fill="var(--mute)">${esc(shortDate(k))}</text>`;
      out += `<rect data-i="${i}" x="${L + i * bw}" y="0" width="${bw}" height="${H - B}" fill="transparent"/>`;
    });
    svg.innerHTML = out;
    svg.onmousemove = svg.ontouchstart = e => {
      const t = e.target.closest('rect[data-i]'); if (!t) return; const k = keys[+t.dataset.i], d = D(k);
      tt.style.display = 'block'; tt.style.left = clamp(+t.getAttribute('x') + bw / 2, 70, W - 70) + 'px'; tt.style.top = '40px';
      tt.textContent = `${shortDate(k)}: ${stg.map(s => `${s[0]} ${hm(d[s[1]])}`).join(' · ')}`;
    };
    svg.onmouseleave = () => tt.style.display = 'none';
  };
  if (box._ro) box._ro.disconnect(); box._ro = new ResizeObserver(draw); box._ro.observe(box);
}

// ---------- shell ----------
const TABS = [['today', 'Today', '<path d="M4 14h4l2-5 4 10 2-5h4"/>'], ['sleep', 'Sleep', '<path d="M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z"/>'], ['age', 'Bio age', '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>'], ['trends', 'Trends', '<path d="M4 18l5-6 4 3 7-9"/>'], ['journal', 'Journal', '<path d="M6 4h12v16H6zM9 9h6M9 13h6"/>'], ['settings', 'Settings', '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>']];
const TITLES = { today: 'Today', sleep: 'Sleep', age: 'Biological age', trends: 'Trends', journal: 'Journal', settings: 'Settings' };
let view = TABS.some(t => t[0] === location.hash.slice(1)) ? location.hash.slice(1) : 'today';
const R = { today: renderToday, sleep: renderSleep, age: renderAge, trends: renderTrends, journal: renderJournal, settings: renderSettings };

function renderChrome() {
  const navHtml = TABS.map(t => `<button data-go="${t[0]}" ${t[0] === view ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${t[2]}</svg>${t[1]}</button>`).join('');
  $('#nav').innerHTML = navHtml; $('#tabbar').innerHTML = navHtml;
  $('#viewTitle').textContent = TITLES[view];
  $('#syncInfo').textContent = syncing ? 'Syncing…' : S.settings.sample ? 'Sample data' : S.lastSync ? 'Synced ' + new Date(S.lastSync).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'Not synced yet';
  const sb = $('#syncBtn'); sb.hidden = ME.user.guest; sb.classList.toggle('spin', syncing); sb.disabled = syncing;
  const u = ME.user, ub = $('#userBtn');
  ub.innerHTML = u.picture ? `<img src="${esc(u.picture)}" alt="" referrerpolicy="no-referrer">` : esc((u.name || '?').trim()[0].toUpperCase());
  $('#userMenu').innerHTML = `<div class="who"><b>${esc(u.name)}</b><span>${esc(u.guest ? 'Guest account' : u.email)}</span></div>
    <button role="menuitem" data-go="settings">Settings</button>${u.guest ? '<button role="menuitem" data-act="google">Sign in with Google</button>' : ''}<button role="menuitem" data-act="logout">Sign out</button>`;
}
function render() {
  if (!S) return;
  renderChrome(); renderBanner();
  document.querySelectorAll('section[data-view]').forEach(s => s.classList.toggle('on', s.dataset.view === view));
  R[view]();
}
const go = v => { view = v; history.replaceState(null, '', '#' + v); closeMenu(); render(); scrollTo(0, 0); };
const closeMenu = () => { $('#userMenu').hidden = true; $('#userBtn').setAttribute('aria-expanded', 'false'); };

function showLogin(errorCode) {
  $('#boot').hidden = true; $('#app').hidden = true; $('#login').hidden = false;
  const msg = {
    denied: 'Sign-in was cancelled.', state: 'That sign-in link expired. Please try again.', google_error: 'Google sign-in failed. Please try again.',
    not_allowed: 'This Google account is not allowed to use this Pulse Age server.', unverified: 'Your Google email address is not verified.',
    not_configured: 'Google sign-in is not set up on this server yet. Add the OAuth client to .env (see README).', busy: 'Too many sign-ins in progress. Try again shortly.',
  }[errorCode];
  $('#loginError').hidden = !msg; $('#loginError').textContent = msg || '';
}
async function showApp() {
  $('#boot').hidden = true; $('#login').hidden = true; $('#app').hidden = false;
  render();
}

// ---------- events ----------
document.addEventListener('click', async e => {
  if (!e.target.closest('#userMenu, #userBtn')) closeMenu();
  if (e.target.closest('#userBtn')) { const m = $('#userMenu'); m.hidden = !m.hidden; $('#userBtn').setAttribute('aria-expanded', String(!m.hidden)); return; }
  if (e.target.closest('#syncBtn')) return syncNow();
  const g = e.target.closest('[data-go]'); if (g) return go(g.dataset.go);
  const m = e.target.closest('[data-m]'); if (m) { trM = +m.dataset.m; return renderTrends(); }
  const r = e.target.closest('[data-r]'); if (r) { trR = +r.dataset.r; return renderTrends(); }
  const a = e.target.closest('[data-act]'); if (!a) return;
  closeMenu();
  try {
    switch (a.dataset.act) {
      case 'sync': return syncNow();
      case 'google': location.href = '/auth/google'; return;
      case 'logout': return signOut();
      case 'diag': return navigator.clipboard.writeText(JSON.stringify(S.debug, null, 1)).then(() => toast('Diagnostics copied.'), () => toast('Copy failed.'));
      case 'sample':
        if (!S.settings.sample && dayKeys().length && !await confirmDialog('Replace with sample data?', 'Your synced days and journal will be replaced by 60 days of sample data. Syncing again brings your own data back (last 35 days).', 'Load sample data')) return;
        await api('POST', '/api/sample', { today: today() }); await loadData(); render(); return toast('Sample data loaded.');
      case 'clear':
        if (!await confirmDialog('Erase health data?', 'All synced days and journal entries will be deleted from the server. Your account stays.', 'Erase')) return;
        await api('DELETE', '/api/data'); await loadData(); render(); return toast('Health data erased.');
      case 'delete':
        if (!await confirmDialog('Delete your account?', 'This permanently deletes your account and all its data, and revokes Pulse Age’s access to your Google account. This cannot be undone.', 'Delete account')) return;
        await api('DELETE', '/api/account'); ME = null; S = null; boot(); return toast('Account deleted.');
    }
  } catch (err) { if (!(err instanceof AuthError)) toast(err.message); }
});

const saveProfile = debounce(async () => {
  try { const r = await api('PUT', '/api/profile', S.profile); S.profile = r.profile; toast('Profile saved.'); } catch (e) { toast(e.message); }
}, 400);
function debounce(fn, ms) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

document.addEventListener('change', async e => {
  const t = e.target;
  try {
    if (t.dataset.h) {
      const k = today(); const j = { ...(S.journal[k] || {}), [t.dataset.h]: t.checked };
      S.journal[k] = j; await api('PUT', `/api/journal/${k}`, j); return;
    }
    if (t.id === 'wake') { const r = await api('PUT', '/api/settings', { wake: t.value || '07:00' }); S.settings = r.settings; return toast('Wake time saved.'); }
    const map = { pAge: 'age', pSex: 'sex', pH: 'height', pW: 'weight' };
    if (map[t.id]) { S.profile[map[t.id]] = t.id === 'pSex' ? t.value : +t.value; return saveProfile(); }
    if (t.id === 'imp' && t.files[0]) {
      const file = t.files[0]; t.value = '';
      if (file.size > 2e6) return toast('That file is too large.');
      let body; try { body = JSON.parse(await file.text()); } catch { return toast('That file is not a Pulse Age backup.'); }
      const r = await api('POST', '/api/import', body); await loadData(); render(); return toast(`Imported ${r.days} days and ${r.journal} journal entries.`);
    }
  } catch (err) { if (!(err instanceof AuthError)) toast(err.message); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (R[h] && h !== view && S) { view = h; render(); } });

$('#demoBtn').addEventListener('click', async e => {
  e.target.disabled = true;
  try {
    const r = await fetch('/auth/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ today: today() }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not start a guest session.');
    await boot();
  } catch (err) { toast(err.message); } finally { e.target.disabled = false; }
});

// ---------- boot ----------
async function boot() {
  const params = new URLSearchParams(location.search);
  const err = params.get('error');
  if (err) history.replaceState(null, '', location.pathname + location.hash);
  try {
    ME = await api('GET', '/api/me');
    await loadData();
    await showApp();
    // Keep data fresh without the user thinking about it.
    if (!ME.user.guest && ME.health.connected && (!S.lastSync || S.settings.sample === false && Date.now() - S.lastSync > 30 * 60 * 1000)) syncNow({ quiet: !!S.lastSync });
  } catch (e) {
    if (!(e instanceof AuthError)) { $('#boot').hidden = true; toast('Could not reach the Pulse Age server.'); }
    const cfg = await fetch('/api/config').then(r => r.json()).catch(() => ({}));
    $('#demoBtn').hidden = !cfg.demo;
    showLogin(err || (cfg.google === false ? 'not_configured' : null));
  }
}
boot();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
