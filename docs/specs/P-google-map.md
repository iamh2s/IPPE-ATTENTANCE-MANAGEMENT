# Spec P: Google's map inside the app (V1, a delta to Spec O)

**Status:** dropped by the owner on 30 Dec 2026 (see Spec Q).

The owner tried the free map and said: "the map was not good use google map some places are not showen". Asked about the card Google needs, the owner chose "Google Maps, with a card".

## Objective

The Zones and History maps switch from OpenStreetMap (Leaflet) to Google's own map, so HR and supervisors see the places Google knows when they set zones and look at check-in pins.

- Everything Spec O does stays the same. Only the map underneath changes.
- The Google bill must stay at ₹0.

## Current behaviour

These parts of Spec O change: O1, O2, O3, O4 and O8.

- **Library:** Leaflet 1.9.4 in `vendor/leaflet-1.9.4/`, loaded lazily by `js/map-loader.js`.
- **Tiles:** OpenStreetMap tiles.
- **Code:** `js/map.js` exports `zoneMap(host, onPick)` (used by zones.js) and `pinsMap(host)` (used by history.js).
- **CSP:** `img-src` includes `https://tile.openstreetmap.org`, in both `_headers` and the meta tag in index.html.
- **Privacy notice:** `docs/privacy-notice.md` names OpenStreetMap.

## New behaviour

### P-A: the map

- **P1. `js/map.js` draws with the Google Maps JavaScript API**, not Leaflet.
  - It keeps the same exports and the same behaviour for zones.js and history.js:
    - click on the map, or drag the pin, to set a zone's centre;
    - zones as named circles, with off zones looking different;
    - History pins with labels;
    - "Show on map";
    - resize.
  - Names stay text nodes, never HTML strings.
  - Shapes stay out of the Tab order: the rows' buttons are the keyboard path.
- **P2. Map and Satellite views** use Google's map-type control. A site with no label can then be found from the photo.
- **P3. Google's script loads only when the Zones or History screen first needs a map**, as Leaflet does now. It never loads on the check-in screen or the sign-in page, and it loads only once.
- **P4. When the map can't load, the screens say so and everything else works as now.**
  - This covers no key, the daily limit reached, being offline and a refused key.
  - Typing the numbers, pasting from Google Maps, "Use my location" and "View on Google Maps" all keep working.
- **P5. Leaflet and every OpenStreetMap reference are removed.**
  - This covers `vendor/leaflet-1.9.4/`, Leaflet's part of `js/map-loader.js`, the OSM attribution and `tile.openstreetmap.org`.
  - The `/vendor/*` cache rule goes too if nothing else is left in `vendor/`.

### P-B: the key and the bill

- **P6. One browser key, which the owner makes in Google Cloud.**
  - Website restriction: `https://ippe-attendance.pages.dev/*` only.
  - API restriction: Maps JavaScript API only.
  - A daily limit on map loads of 300, so a month stays under Google's free 10,000 map loads.
  - A budget alert of ₹1 on the billing account, emailed to the owner.
- **P7. The key is never in the repo, a chat, a log or a test.**
  - The owner stores it as the GitHub secret `GOOGLE_MAPS_KEY`, in the `cloudflare` environment.
  - The deploy writes the key into the served files.
  - If the secret is missing, the deploy log says so clearly, and the live site falls back to P4.
  - With no key (local runs, tests, forks), P4 applies.
  - A Map ID, if markers need one, is not secret and may go in `js/config.js`.
- **P8. No other Google product.** No Places search, Geocoding or Directions: each is a separately billed product, so ask the owner first.

### P-C: page rules, privacy, owner guide

- **P9. The CSP adds only the Google hosts the Maps script needs**, following Google's CSP guide for the Maps JavaScript API.
  - Apply the change to both `_headers` and the meta tag.
  - Remove `tile.openstreetmap.org`.
  - If Google's script needs `'unsafe-inline'` styles or `'unsafe-eval'`, security decides how to keep the rest of the app strict, and records why.
- **P10. The privacy notice's OpenStreetMap line is replaced:** the maps inside the app are drawn by Google Maps. Google receives the area shown, the viewer's IP address and the page address, under Google's privacy policy. HR updates the Privacy page before real staff use it, as in O11.
- **P11. `docs/google-maps-setup.md`, a step-by-step owner guide covering:**
  1. the Google Cloud project;
  2. the billing account (the owner adds the card);
  3. enabling the Maps JavaScript API;
  4. the key and its two restrictions;
  5. the daily limit;
  6. the ₹1 budget alert;
  7. the Map ID, if needed;
  8. the GitHub secret;
  9. how to see usage;
  10. how to switch the map off (disable the key, or delete the secret and redeploy).

## Success criteria (tests first)

- **`js/map.js` is tested against a fake `google.maps`:**
  - click and drag call `onPick`;
  - `place()` moves the pin and its circle, and removes them;
  - `zones()` fits the view;
  - `pins()` and `show()` work;
  - labels are text nodes;
  - the script is added once, and only on first use;
  - a missing key gives `map_unavailable` and the P4 text.
- **No repo file contains a Google API key.** The CI secret scan checks the `AIza` pattern.
- **Only the listed Google hosts are in the CSP.** The check-in and sign-in screens load nothing from Google.
- **No Leaflet or OpenStreetMap reference remains.**
- **The full suite passes.**
- **On live, after the owner's setup, the tester checks on desktop and phone:**
  - setting a zone by click and by drag;
  - the Satellite view;
  - History pins and "Show on map";
  - the fallback with a wrong key.
- **The owner's Google console shows the key's two restrictions, the daily limit and the ₹1 budget alert** (a screenshot).

## Boundaries

- **Never:**
  - the key or card in the repo, a chat, logs or tests;
  - Google tiles inside Leaflet;
  - any Google product besides the Maps JavaScript API.
- **Ask the owner first:** raising the daily limit, or any new Google product.
- **Unchanged:** everything else in Spec O, the database and the code emails.

## Out of scope

- Place search inside the app: it needs the Places API. Pasting a Google Maps link stays the way to search.
- Street View and directions.

## Who does what

- **frontend:** P1–P5, and P9 with security, with tests.
- **devops:** P7 (the deploy step and the secret scan) and P11 (the owner guide).
- **security:** reviews P9, writes P10, and adds threat model entries: key abuse is capped by P6, and Google's script runs on two screens.
- **tester:** reviews the map tests, then checks on live after the owner's setup.
- **backend:** nothing, because there is no database change.
