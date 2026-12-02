# FitTrack: setup and user guide

FitTrack is a static Progressive Web App (PWA). There is no server and no account: the files are only hosted somewhere so your phone can download them once. After that it runs offline and keeps all data in the phone's browser storage (IndexedDB).

## 1. Put it online (one time, about 10 minutes, free)

GitHub Pages is the most durable free option. Do this on a computer.

1. Create a free account at https://github.com and sign in.
2. Click **+** (top right) → **New repository**. Name it `fittrack`. Choose **Public** (free Pages hosting needs a public repository; it holds only app code, never your data). Click **Create repository**.
3. On the new page click **uploading an existing file**. Unzip `fittrack.zip` and drag **the contents of the folder** (index.html, app.js, styles.css, sw.js, manifest.webmanifest and the `icons` folder) into the browser. Click **Commit changes**.
4. Go to **Settings → Pages**. Under *Build and deployment*, set Source = **Deploy from a branch**, Branch = **main**, folder **/ (root)**. Save.
5. Wait 1 to 2 minutes. Your link is `https://<your-github-username>.github.io/fittrack/`.

Alternative without GitHub: https://app.netlify.com/drop, drag the unzipped folder in, then sign up (free) so the site is not deleted after an hour.

## 2. Install on Android

1. Open the link in **Chrome** on the phone.
2. Tap **⋮ → Add to Home screen → Install** (or the "Install app" banner if it appears).
3. Open FitTrack from the home-screen icon. It runs full-screen and works offline.

## 3. First use

1. **Settings → Profile**: sex, birth date, height, target weight, PAL, goal rate, protein g/kg. Save.
2. **Home → + Weight / waist**: log weight (± 0.1 kg buttons), waist, and once a fortnight neck and hip for the US Navy body-fat estimate.
3. **+ Meal**: food name and kcal (macros optional). Foods you log appear as one-tap chips next time.
4. **+ Activity**: choose a Compendium preset, enter minutes; net kcal is calculated.

The **Adaptive TDEE** tile activates after about 14 days of logged meals plus 8 or more weigh-ins. From then on it is the most reliable estimate of your real expenditure, and the calorie target uses it.

## 4. Back up your data (important)

Data lives only on the phone. Clearing Chrome's site data, uninstalling Chrome or losing the phone deletes it.

- **Settings → Export CSV** once a week. Save the file to Google Drive or e-mail it to yourself.
- To restore (new phone, or after a reset): install the app, then **Settings → Import CSV**. Import merges; it does not duplicate records that already exist.
- The CSV opens in Excel or Google Sheets for your own analysis.

## 5. Updating the app

When a new version is provided, upload the changed files to the same GitHub repository (Add file → Upload files). The phone picks up the update the next time the app is opened while online (open it twice if the change does not show). Your data is not affected.

## 6. Possible next steps

- **Google Sheets sync**: automatic cloud backup and a spreadsheet view, via a small Google Apps Script. Requires a Google account sign-in step.
- **Extra metrics**: sleep hours, water intake, steps, blood pressure, resting heart rate, fasting glucose.
- **Food database**: a personal library of Indonesian foods with kcal per portion, or a lookup against a nutrient database.
- **Reminders**: a daily notification to weigh in and log meals.

## Methods

Every equation and its reference are listed in the app under **Settings → Methods and references**.
