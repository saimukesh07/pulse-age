// All configuration comes from environment variables (see .env.example).
const env = process.env;

const origin = (env.APP_ORIGIN || `http://localhost:${env.PORT || 8080}`).replace(/\/+$/, '');
const production = env.NODE_ENV === 'production';

export const config = {
  port: Number(env.PORT || 8080),
  origin,
  production,
  secureCookies: origin.startsWith('https://'),
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || env.TRUST_PROXY : false,
  dbPath: env.DB_PATH || null,
  google: {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: `${origin}/auth/google/callback`,
  },
  tokenKey: env.TOKEN_ENC_KEY || '',
  // Comma-separated list of Google emails allowed to sign in. Empty = anyone with a Google account.
  allowedEmails: (env.ALLOWED_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  // Sample-data accounts (no Google needed). On by default outside production.
  allowDemo: env.ALLOW_DEMO ? env.ALLOW_DEMO === 'true' : !production,
  sessionDays: 30,
};

export const googleConfigured = () => Boolean(config.google.clientId && config.google.clientSecret);

if (!/^[A-Za-z0-9+/=_-]{43,}$/.test(config.tokenKey)) {
  console.error('\nTOKEN_ENC_KEY is missing or too short. Run `npm run setup` to create a .env file.\n');
  process.exit(1);
}
