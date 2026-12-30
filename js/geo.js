// Location helpers for zones and check-in. The rules are pure (tested); here() is the only browser call.
// Honest limit: this is the person's browser reporting its own position, so a fake-location app can fool it. The server decides what counts.
export const PING_MS = 2 * 60 * 1000;
export const MAX_ACCURACY_M = 150; // a worse fix is not used to place a zone
export const RADIUS = { min: 100, max: 2000, def: 150 }; // indoor GPS is rough, so zones are never tiny

// Send a location ping now? Only while checked in, and only while the page is visible.
// force: the page just became visible again, so send one at once instead of waiting out the 2 minutes.
export const shouldPing = ({ stage, visible, last, now, force = false }) =>
  stage === 'working' && visible && (force || last == null || now - last >= PING_MS);

export const accuracyOk = (m) => Number.isFinite(m) && m >= 0 && m <= MAX_ACCURACY_M;

// '' when the zone form is fine, else the first thing to fix. Inputs are the raw field strings.
export function zoneProblem({ name, lat, lng, radius }) {
  const num = (v) => (String(v).trim() === '' ? NaN : Number(v));
  if (!String(name).trim()) return 'Enter a name for the zone.';
  if (!(num(lat) >= -90 && num(lat) <= 90)) return 'Latitude must be a number from -90 to 90.';
  if (!(num(lng) >= -180 && num(lng) <= 180)) return 'Longitude must be a number from -180 to 180.';
  const r = num(radius);
  if (!Number.isInteger(r) || r < RADIUS.min || r > RADIUS.max) return `Radius must be a whole number of metres from ${RADIUS.min} to ${RADIUS.max}.`;
  return '';
}

export const scopeLabel = (scope, role) => (scope === 'everyone' ? 'Everyone' : role === 'supervisor' ? 'Your team' : 'One team');

export const whereError = (kind) =>
  ({
    denied: 'Location is blocked. Allow location for this site in your browser settings, and turn on precise location.',
    timeout: 'Finding your location timed out. Go near a window or outdoors and try again.',
  })[kind] ?? 'Your location is not available on this device right now.';

// Resolves { lat, lng, accuracy } (metres, rounded up) or { error: 'denied' | 'timeout' | 'unavailable' }. Never rejects.
export const here = () =>
  new Promise((resolve) => {
    if (!globalThis.navigator?.geolocation) return resolve({ error: 'unavailable' });
    // The browser's own 15 s timeout does not run while a permission prompt is open, so this timer ends the wait.
    const timer = setTimeout(() => resolve({ error: 'timeout' }), 30000);
    navigator.geolocation.getCurrentPosition(
      (p) => (clearTimeout(timer), resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.ceil(p.coords.accuracy) })),
      (e) => (clearTimeout(timer), resolve({ error: e.code === 1 ? 'denied' : e.code === 3 ? 'timeout' : 'unavailable' })),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });

// ---- Google Maps links (Spec N). Links only: no API key, no script, and pasted text is read as text, never fetched or opened. ----
export const MAX_PASTE = 4000; // Google Maps place links run to about 2,000 characters; anything longer is not one
const NUM = '-?\\d+(?:\\.\\d+)?';
// Worded from Google Maps Help, "Search by latitude & longitude": right-click on a computer; touch and hold on a phone, then the numbers show in the search box (Android) or the card (iPhone).
const HOW = 'On a computer, right-click the place in Google Maps and click the numbers at the top of the menu to copy them. On a phone, touch and hold the exact spot in Google Maps until a red pin drops, then copy the numbers shown (Android: in the search box; iPhone: in the card that opens). Paste them here.';
const PLAIN = new RegExp(`^(${NUM})(?:\\s*,\\s*|\\s+)(${NUM})$`); // one separator pattern: spaces never match twice, so there is no backtracking // "12.97160, 77.59460", as Google Maps copies it
const PIN = new RegExp(`!3d(${NUM})!4d(${NUM})`); // the place's own pin
const QUERY = new RegExp(`[?&](?:q|query|ll)=(${NUM}),\\s*(${NUM})(?![\\d.])`);
const CENTRE = new RegExp(`@(${NUM}),(${NUM})(?![\\d.])`); // where the map is centred: the last resort
const onGlobe = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

// A Google Maps page (not a short link, not another site, not another Google page); null otherwise.
function mapsPage(text) {
  try {
    const u = new URL(text);
    const google = /^(www\.|maps\.)?google\.[a-z.]{2,}$/i.test(u.hostname);
    return /^https?:$/.test(u.protocol) && google && (u.hostname.toLowerCase().startsWith('maps.') || u.pathname.startsWith('/maps')) ? u : null;
  } catch {
    return null;
  }
}

/** Pasted text to { lat, lng }, or { problem } saying what to do. Reads the pin, then q= / query= / ll=, then the map centre. */
export function parseMapsText(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_PASTE) return { problem: `That text is too long to be a Google Maps link. ${HOW}` }; // checked before any pattern runs
  const t = raw.trim();
  if (/maps\.app\.goo\.gl|goo\.gl\/maps/i.test(t)) return { problem: `Share links from Google Maps (maps.app.goo.gl) cannot be read. ${HOW}` };
  let found = t.match(PLAIN);
  if (!found) {
    const u = mapsPage(t);
    if (u) {
      let s = u.pathname + u.search;
      try {
        s = decodeURIComponent(s); // %2C is a comma
      } catch {
        // keep it as it is
      }
      found = s.match(PIN) ?? s.match(QUERY) ?? s.match(CENTRE);
    }
  }
  if (!found) return { problem: `That could not be read as Google Maps numbers or a full Google Maps link. ${HOW}` };
  const [lat, lng] = [Number(found[1]), Number(found[2])];
  if (!onGlobe(lat, lng)) return { problem: 'Those numbers are not on the map. Latitude must be from -90 to 90 and longitude from -180 to 180.' };
  return { lat, lng };
}

/** The Google Maps address of a point, built only from finite numbers on the globe; '' otherwise. */
export const mapsUrl = (lat, lng) => (onGlobe(lat, lng) ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` : '');

/** "±13 m" for a saved accuracy in metres; '' when there is none. */
export const accuracyText = (m) => (Number.isFinite(m) && m >= 0 ? `±${Math.ceil(m)} m` : '');

/** Metres between two points: the server's private.dist_m (haversine, R = 6371008.8) in JavaScript, so the words agree with the zone check. */
export const distanceM = (lat1, lng1, lat2, lng2) => {
  const rad = Math.PI / 180;
  const h = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
};
