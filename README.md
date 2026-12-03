# Pulse Age

A phone app (installable web app) that reads your Fitbit data and shows, every morning:

- **Recovery %**: HRV and resting heart rate compared with your own 30-day baseline, plus sleep, breathing rate and skin temperature
- **Strain (0–21)**: from heart-rate zone minutes and steps, with a daily target based on recovery
- **Sleep performance**: sleep vs. sleep need (base need + extra from yesterday's strain + recent sleep debt), stages, consistency, and a suggested bedtime
- **Biological age**: an estimate built from VO₂ max, HRV, resting HR, sleep, steps and BMI, with a breakdown of what adds or removes years, and a trend chart
- **Journal**: daily habits (alcohol, late caffeine, screens…) matched to next-day recovery
- **Trends**: 7/30/60/90-day charts

All data stays in your phone's browser. The only network calls go to Fitbit.

> Biological age here is a wellness estimate, not a medical test.

## Setup (about 15 minutes, free)

### 1. Host the app (GitHub Pages)
1. Create a new **public** GitHub repo, e.g. `pulse-age`.
2. Upload `index.html`, `manifest.webmanifest`, `sw.js` and `icon.svg`.
3. In the repo, go to **Settings → Pages → Branch: main / root → Save**.
4. Your app URL will be `https://<your-username>.github.io/pulse-age/`.

### 2. Register a Fitbit app
1. Go to **https://dev.fitbit.com/apps/new** and sign in with your Fitbit/Google account.
2. Set **OAuth 2.0 Application Type** to **Client**.
3. Set **Redirect URL** to your exact app URL from step 1 (with the trailing `/`).
4. Fill in the other required fields (any website URL, such as your GitHub Pages URL, is fine). Save.
5. Copy the **OAuth 2.0 Client ID**.

### 3. Connect on your phone
1. Open the app URL in Chrome (Android) or Safari (iPhone).
2. Go to **Settings**, paste the Client ID and tap **Connect Fitbit**. Allow all permissions.
3. Add it to your home screen: Chrome menu → *Add to Home screen*, or Safari Share → *Add to Home Screen*.

The app syncs the last 30 days each time you open it (at most every 30 minutes).

## Notes
- HRV, SpO₂, breathing rate and skin temperature come only from nights when you **wore the tracker to sleep**.
- VO₂ max ("Cardio Fitness Score") appears after GPS runs or walks. Without it, biological age uses the other factors.
- If a data type isn't supported by your device, the app says so after syncing and skips it.
- Google is moving Fitbit accounts and APIs over to Google services. If the Fitbit Web API changes, the sync code (`sync()` in `index.html`) is the only part that would need updating.
