# Pulse Age

An installable web app that reads your Fitbit data (through the Google Health API) and shows, every morning:

- **Recovery %**: HRV and resting heart rate against your own 30-day baseline, plus sleep, breathing rate and skin temperature
- **Strain (0–21)**: from heart-rate zone minutes and steps, with a daily target based on recovery
- **Sleep performance**: sleep vs. sleep need, stages, consistency and a suggested bedtime
- **Biological age**: an estimate from VO₂ max, HRV, resting HR, sleep, steps and BMI, with a breakdown and trend
- **Journal**: daily habits matched to next-day recovery
- **Trends**: 7/30/60/90-day charts

> Biological age here is a wellness estimate, not a medical test.

## How it works

```
browser (public/)  ──cookie session──▶  Node server (server/)  ──OAuth refresh token──▶  Google Health API
                                              │
                                         SQLite (data/)
```

- **Sign in with Google** is the only login. The same consent grants read-only access to Google Health.
- The server keeps an **encrypted refresh token**, so syncing no longer needs a new sign-in every hour.
- Days, journal, profile and settings are stored per user in SQLite, so they're available on any device.

### Security
- Server-side OAuth authorization-code flow with **PKCE** and a `state` bound to the browser by a cookie
- Google tokens encrypted at rest with **AES-256-GCM** (`TOKEN_ENC_KEY` never touches the database)
- Sessions: random 256-bit IDs in an **HttpOnly, SameSite=Lax** cookie (`Secure` + `__Host-` prefix on HTTPS); only a SHA-256 hash is stored; rotated on sign-in; 30-day sliding expiry
- **CSRF**: per-session token header on every state-changing request, plus an Origin check
- **Helmet** headers with a strict Content-Security-Policy (no inline scripts), HSTS on HTTPS, `frame-ancestors 'none'`
- **Rate limits** on sign-in, the API, and sync
- All input validated and whitelisted on the server; everything rendered in the page is escaped
- Optional `ALLOWED_EMAILS` allow-list so only you (or your family) can sign in
- "Delete account" removes all data and revokes Google access

## Run it locally

Needs Node.js 22.13 or newer (locally it uses the built-in `node:sqlite`; set `DATABASE_URL` to use Postgres instead).

```powershell
npm install
npm run setup     # creates .env with a fresh encryption key
npm start         # http://localhost:8080
```

Without Google set up, you can still click **Try it with sample data** to use a guest account.

### Set up Google sign-in
1. Make sure your Fitbit account is moved to your Google account and you've signed in to the Google Health (Fitbit) app with it.
2. In Google Cloud Console, enable **Google Health API** (`health.googleapis.com`) on your project.
3. OAuth consent screen: user type External, status Testing; add your Gmail under **Test users**; add scopes `openid`, `email`, `profile`, `googlehealth.activity_and_fitness.readonly`, `googlehealth.health_metrics_and_measurements.readonly`, `googlehealth.sleep.readonly`, `googlehealth.profile.readonly`.
4. Credentials → **OAuth client ID → Web application**. Add the Authorized redirect URI `http://localhost:8080/auth/google/callback` (and your production URL's `/auth/google/callback` later).
5. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then restart `npm start`.

## Deploy (free: Render + Neon)

The server uses **Postgres when `DATABASE_URL` is set**, otherwise a local SQLite file. Render's free plan has no disk, so the live site uses a free Postgres database.

1. **Neon** (https://neon.tech, free): create a project and copy its connection string (`postgresql://…?sslmode=require`).
2. **Render** (https://render.com, free): New → **Blueprint** → pick this repo. `render.yaml` sets everything up; fill in the secret values:
   - `APP_ORIGIN` = `https://<your-service>.onrender.com`
   - `DATABASE_URL` = the Neon connection string
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_ENC_KEY` (a new random key is fine), optionally `ALLOWED_EMAILS`
3. In Google Cloud → your OAuth client, add the redirect URI `https://<your-service>.onrender.com/auth/google/callback`.

Every push to `main` redeploys. The free service sleeps after 15 minutes idle; the first visit after that takes ~30–50 s.
Guest sample-data accounts are off in production unless `ALLOW_DEMO=true`.

## Tests

```powershell
npm test
```
