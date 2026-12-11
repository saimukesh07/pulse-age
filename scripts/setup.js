// Creates .env with a fresh encryption key. Safe to re-run: never overwrites an existing key.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const envFile = path.join(root, '.env');
let text = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : fs.readFileSync(path.join(root, '.env.example'), 'utf8');

if (/^TOKEN_ENC_KEY=\S{43,}/m.test(text)) {
  console.log('.env already has an encryption key. Nothing changed.');
} else {
  const key = crypto.randomBytes(32).toString('base64url');
  text = /^TOKEN_ENC_KEY=.*$/m.test(text) ? text.replace(/^TOKEN_ENC_KEY=.*$/m, `TOKEN_ENC_KEY=${key}`) : `${text.trimEnd()}\nTOKEN_ENC_KEY=${key}\n`;
  fs.writeFileSync(envFile, text, { mode: 0o600 });
  console.log('Created .env with a new TOKEN_ENC_KEY.');
}
console.log('Next: add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env, then run `npm start`.');
