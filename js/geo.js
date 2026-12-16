// Location helpers for zones and check-in. The rules are pure (tested); here() is the only browser call.
// Honest limit: this is the person's browser reporting its own position, so a fake-location app can fool it. The server decides what counts.
export const PING_MS = 2 * 60 * 1000;
export const MAX_ACCURACY_M = 150; // a worse fix is not used to place a zone
export const RADIUS = { min: 100, max: 2000, def: 150 }; // indoor GPS is rough, so zones are never tiny

// Send a location ping now? Only while checked in and not on lunch, and only while the page is visible.
// force: the page just became visible again, so send one at once instead of waiting out the 2 minutes.
export const shouldPing = ({ stage, visible, last, now, force = false }) =>
  (stage === 'working' || stage === 'out') && visible && (force || last == null || now - last >= PING_MS);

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
