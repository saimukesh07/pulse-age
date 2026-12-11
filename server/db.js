// Database access. Uses Postgres when DATABASE_URL is set (e.g. Neon on Render),
// otherwise a local SQLite file. Both go through the same small async API:
//   q(sql, params) -> rows     one(sql, params) -> row     run(sql, params)     tx(async t => ...)
// SQL is written with `?` placeholders and runs on both engines.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

export const isPg = Boolean(process.env.DATABASE_URL);
let impl;

if (isPg) {
  const { default: pg } = await import('pg');
  pg.types.setTypeParser(20, v => parseInt(v, 10)); // BIGINT -> number (timestamps in ms fit safely)
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 30000 });
  pool.on('error', e => console.error('Postgres pool error:', e.message));
  const toPg = sql => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  const runner = c => ({
    q: async (sql, p = []) => (await c.query(toPg(sql), p)).rows,
    one: async (sql, p = []) => (await c.query(toPg(sql), p)).rows[0],
    run: async (sql, p = []) => { const r = await c.query(toPg(sql), p); return { changes: r.rowCount }; },
  });
  impl = {
    ...runner(pool),
    tx: async fn => {
      const c = await pool.connect();
      try { await c.query('BEGIN'); const r = await fn(runner(c)); await c.query('COMMIT'); return r; }
      catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
      finally { c.release(); }
    },
    exec: sql => pool.query(sql),
  };
} else {
  const { DatabaseSync } = await import('node:sqlite');
  const file = config.dbPath || path.join(import.meta.dirname, '..', 'data', 'pulse-age.db');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const r = {
    q: async (sql, p = []) => db.prepare(sql).all(...p),
    one: async (sql, p = []) => db.prepare(sql).get(...p),
    run: async (sql, p = []) => { const x = db.prepare(sql).run(...p); return { changes: Number(x.changes) }; },
  };
  impl = {
    ...r,
    // node:sqlite is synchronous, so nothing else runs between these statements.
    tx: async fn => {
      db.exec('BEGIN');
      try { const out = await fn(r); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    exec: async sql => db.exec(sql),
  };
}

export const { q, one, run, tx } = impl;

const ID = isPg ? 'BIGSERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY';
const BIG = isPg ? 'BIGINT' : 'INTEGER';
await impl.exec(`
CREATE TABLE IF NOT EXISTS users (
  id          ${ID},
  google_sub  TEXT UNIQUE,
  email       TEXT,
  name        TEXT,
  picture     TEXT,
  is_demo     SMALLINT NOT NULL DEFAULT 0,
  profile     TEXT NOT NULL DEFAULT '{}',
  settings    TEXT NOT NULL DEFAULT '{}',
  last_sync   ${BIG},
  sync_debug  TEXT,
  created_at  ${BIG} NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash     TEXT PRIMARY KEY,
  user_id     ${BIG} NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf        TEXT NOT NULL,
  created_at  ${BIG} NOT NULL,
  expires_at  ${BIG} NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS google_tokens (
  user_id     ${BIG} PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  refresh_enc TEXT,
  access_enc  TEXT,
  access_exp  ${BIG},
  scope       TEXT
);
CREATE TABLE IF NOT EXISTS days (
  user_id ${BIG} NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date    TEXT NOT NULL,
  data    TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);
CREATE TABLE IF NOT EXISTS journal (
  user_id ${BIG} NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date    TEXT NOT NULL,
  data    TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);
`);

export const json = (s, fallback = {}) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };

// Remove expired sessions and day-old sample accounts.
export async function cleanup() {
  const now = Date.now();
  await run('DELETE FROM sessions WHERE expires_at < ?', [now]);
  await run('DELETE FROM users WHERE is_demo = 1 AND created_at < ?', [now - 24 * 3600 * 1000]);
}
