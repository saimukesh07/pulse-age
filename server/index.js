import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config, googleConfigured } from './config.js';
import { cleanup, isPg } from './db.js';
import { loadSession, checkOrigin } from './sessions.js';
import { auth } from './auth.js';
import { api } from './api.js';

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', config.trustProxy);

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", 'https://fonts.googleapis.com'],
      styleSrcAttr: ["'unsafe-inline'"], // computed widths/colours on gauges and charts
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'https://*.googleusercontent.com'],
      connectSrc: ["'self'"],
      manifestSrc: ["'self'"],
      workerSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      ...(config.secureCookies ? { upgradeInsecureRequests: [] } : {}),
    },
  },
  strictTransportSecurity: config.secureCookies ? { maxAge: 31536000, includeSubDomains: true } : false,
  referrerPolicy: { policy: 'same-origin' },
  crossOriginEmbedderPolicy: false,
}));
app.use((req, res, next) => { res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()'); next(); });

const limiter = (windowMs, limit) => rateLimit({ windowMs, limit, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many requests. Slow down a little.' } });
app.use('/auth', limiter(15 * 60_000, 40));
app.use('/api', limiter(60_000, 240));

// Health check for the host (Render pings this).
app.get('/healthz', (req, res) => res.type('text').send('ok'));

app.use(express.json({ limit: '2mb' }));
app.use(checkOrigin);
app.use(loadSession);

app.use('/auth', auth);
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

const pub = path.join(import.meta.dirname, '..', 'public');
app.use(express.static(pub, {
  index: 'index.html',
  setHeaders: (res, file) => { if (/\.(html|js|webmanifest)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); },
}));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong.' });
});

const tidy = () => cleanup().catch(e => console.warn('Cleanup failed:', e.message));
tidy();
setInterval(tidy, 3600_000).unref();

app.listen(config.port, err => {
  if (err) {
    console.error(err.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Stop the other server (or set PORT in .env) and try again.` : err);
    process.exit(1);
  }
  console.log(`Pulse Age running at ${config.origin} (database: ${isPg ? 'Postgres' : 'SQLite'})`);
  if (!googleConfigured()) console.log('Google sign-in is not configured yet: add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env (see README).');
  if (config.allowDemo) console.log('Guest (sample data) sign-in is enabled.');
});
