# Pulse Age

A phone app (installable web app) that reads your Fitbit data and shows, every morning:

- **Recovery %**: HRV and resting heart rate compared with your own 30-day baseline, plus sleep, breathing rate and skin temperature
- **Strain (0–21)**: from heart-rate zone minutes and steps, with a daily target based on recovery
- **Sleep performance**: sleep vs. sleep need (base need + extra from yesterday's strain + recent sleep debt), stages, consistency, and a suggested bedtime
- **Biological age**: an estimate built from VO₂ max, HRV, resting HR, sleep, steps and BMI, with a breakdown of what adds or removes years, and a trend chart
- **Journal**: daily habits (alcohol, late caffeine, screens…) matched to next-day recovery
- **Trends**: 7/30/60/90-day charts

All data stays in your phone's browser. The only network calls go to Google sign-in and the Google Health API.

> Biological age here is a wellness estimate, not a medical test.

## Setup

The legacy Fitbit Web API was turned off on 2 November 2026. Fitbit data is now read through the **Google Health API** with Google sign-in.

1. Make sure your Fitbit account is moved to your Google account, and that you've signed in to the Google Health (Fitbit) phone app with it.
2. In Google Cloud Console, create a project and enable **Google Health API** (`health.googleapis.com`).
3. Set up the OAuth consent screen: user type External, publishing status Testing. Add your own Gmail under **Test users**, and add the scopes `googlehealth.activity_and_fitness.readonly`, `googlehealth.health_metrics_and_measurements.readonly`, `googlehealth.sleep.readonly` and `googlehealth.profile.readonly`.
4. Create an OAuth client ID of type **Web application**. Set Authorized JavaScript origin to `https://saimukesh07.github.io`.
5. Open the app, go to Settings, paste the Client ID and tap **Connect Google Health**.

Google sign-in lasts one hour. When it expires, tap **Sync now** to refresh it; it takes one tap and you don't need to enter a password again.

## Notes
- HRV, SpO₂, breathing rate and skin temperature come only from nights when you **wore the tracker to sleep**.
- VO₂ max ("Cardio Fitness Score") appears after GPS runs or walks. Without it, biological age uses the other factors.
- If a data type isn't supported by your device, the app says so after syncing and skips it.
- If heart-rate zone minutes don't appear, use Settings → Copy diagnostics and send the result, so the parser can be adjusted.
