# FitTrack

A get-in-shape app for your phone: three short full-body workouts a week (at home or at the gym) that get a
little harder each time, plus cardio and body-weight tracking with progress charts.

Plain HTML/JS installable app (same setup as Sample Keys: `sw.js` for offline use, `manifest.webmanifest` + `icons/`
so it can be installed). No build step. Data lives in the phone's browser storage, and signing in (**Settings → Cloud
backup**) mirrors it to Firestore so it survives a lost phone or a cleared browser.

## Cloud sync

FitTrack uses the **Sample Keys Firebase project** (`sample-keys-212ed`): same sign-in (Google or email), same allowed
domain and App Check key. Data is stored under `fittrack/{uid}` (settings, weigh-ins, check-ins) and
`fittrack/{uid}/workouts/{id}` (one document per session). See the comment at the top of `sync.js`.

The database rules live in **`Sample Keys/firestore.rules`** (the FitTrack section). That file is the only rules file for
the whole project: after editing it, paste all of it into **Firebase console → Firestore Database → Rules** and click
**Publish**.

## Run it locally

```bash
python3 -m http.server 8765
```

Then open <http://localhost:8765>.

## Put it on your phone

Host the folder on GitHub Pages (same steps as `Sample Keys/SETUP.md` section 3), open the address on your phone, then:

- **iPhone (Safari):** Share → Add to Home Screen
- **Android (Chrome):** ⋮ → Install app

## Files

| File | What it is |
| --- | --- |
| `index.html` | The whole app: plan, workout logger, rest timer, cardio/weight logs, charts, settings |
| `sync.js` | Sign-in and cloud sync |
| `firebase-config.js` | Firebase project settings (`null` = sync off) |
| `sw.js` | Offline support |
| `manifest.webmanifest`, `icons/` | Lets phones install it as an app |
