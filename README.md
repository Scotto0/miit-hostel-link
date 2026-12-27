# MIIT Hostel Link

Website Version: 2026.12.27.12

A compact passenger and driver prototype for the MIIT hostel route. This version uses a wider 460 x 900 desktop frame and a distinct indigo, violet, and coral visual theme. The layout becomes full-screen on smaller devices.

## Files

- `index.html` contains the three views and accessible controls.
- `styles.css` contains the complete visual theme and responsive layout.
- `app.js` contains booking, map, payment demo, driver status, and ledger logic.
- `firebase-config.example.js` is a safe template. Copy it to `firebase-config.js` and enter your Firebase web configuration before deploying.

## GitHub and Netlify

1. Upload the files to the repository root.
2. Copy `firebase-config.example.js` to `firebase-config.js` and fill in the Firebase values.
3. Publish Realtime Database rules that allow the public demo path used by `app.js`.
4. Deploy the repository root to Netlify. Open the same URL on the passenger and driver devices.
