import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.TOKEN_ENC_KEY ||= 'x'.repeat(43);
process.env.DB_PATH = ':memory:';
process.env.GOOGLE_CLIENT_ID = 'cid.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'secret';
const { encrypt, decrypt } = await import('../server/crypto.js');
const { authUrl, HEALTH_SCOPES } = await import('../server/google.js');
const { cleanDay, cleanProfile, clientToday, utcToday } = await import('../server/data.js');
const { zoneMinutes } = await import('../server/sync.js');

test('tokens round-trip and tampering is detected', () => {
  const e = encrypt('refresh-token-123');
  assert.notEqual(e, 'refresh-token-123');
  assert.equal(decrypt(e), 'refresh-token-123');
  const parts = e.split('.'); parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('A') ? 'BB' : 'AA');
  assert.throws(() => decrypt(parts.join('.')));
});

test('Google auth URL uses PKCE, offline access and health scopes', () => {
  const u = new URL(authUrl({ state: 's', verifier: 'v'.repeat(50), consent: true }));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.match(u.searchParams.get('prompt'), /consent/);
  for (const s of HEALTH_SCOPES) assert.ok(u.searchParams.get('scope').includes(s));
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:8080/auth/google/callback');
});

test('input cleaning drops unknown and invalid fields', () => {
  assert.deepEqual(cleanDay({ hrv: 50, vo2: '46-50', evil: '<x>', rhr: 'NaN' }), { hrv: 50, vo2: 48 });
  assert.deepEqual(cleanProfile({ age: 500, sex: 'x', height: 180 }, { age: 30, sex: 'male' }), { age: 30, sex: 'male', height: 180 });
  assert.equal(clientToday('1999-01-01'), utcToday());
});

test('heart-rate zone parsing', () => {
  const z = zoneMinutes({ zones: [{ zone: 'VIGOROUS', duration: '600s' }, { zone: 'PEAK', durationMillis: 120000 }] });
  assert.deepEqual(z, { VIGOROUS: 10, PEAK: 2 });
});
