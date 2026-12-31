// The Android app's side of the website (Spec S). The app is a Capacitor shell around this live site: it injects window.Capacitor,
// and the page talks to the native plugins through it. No npm package is imported here, so the website works unchanged in a browser.
import { PING_MS } from './geo.js';
export { PING_MS };

const cap = () => globalThis.Capacitor;
export const inApp = () => {
  try {
    return cap()?.isNativePlatform?.() === true;
  } catch {
    return false;
  }
};

const proxies = new WeakMap(); // per Capacitor object: registerPlugin once per name, a second call warns
const plugin = (name) => {
  const byName = proxies.get(cap()) ?? proxies.set(cap(), new Map()).get(cap());
  return byName.get(name) ?? (byName.set(name, cap().registerPlugin(name)), byName.get(name));
};

// ---- the location service while checked in (S3) ----
let watcher = null; // the plugin's id for the running watcher
let starting = false;
let want = false; // false once stop was asked, also while the service is still starting
let lastSent = 0;
const NOTE = { backgroundTitle: 'IPPE Attendance', backgroundMessage: 'IPPE Attendance is checking your location while you are checked in.' };
const real = (n, lim) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= lim;

/** Start the location service. onReading({ lat, lng, accuracy }) gets at most one reading per 2 minutes; a fake (mock) reading is dropped. */
export async function startTracking(onReading) {
  want = true;
  if (watcher !== null || starting) return;
  starting = true;
  lastSent = 0;
  try {
    const id = await plugin('BackgroundGeolocation').addWatcher({ ...NOTE, requestPermissions: true, stale: false, distanceFilter: 0 }, (loc) => {
      if (!want || !loc || loc.simulated === true || !real(loc.latitude, 90) || !real(loc.longitude, 180) || !real(loc.accuracy, 1e6)) return;
      if (Date.now() - lastSent < PING_MS) return;
      lastSent = Date.now();
      onReading({ lat: loc.latitude, lng: loc.longitude, accuracy: loc.accuracy });
    });
    if (want) watcher = id;
    else await plugin('BackgroundGeolocation').removeWatcher({ id }); // checked out while it was starting
  } catch {
    watcher = null; // permission refused or plugin missing: the next start tries again, and the person sees the usual location note
  } finally {
    starting = false;
  }
}

export async function stopTracking() {
  want = false;
  if (watcher === null) return;
  const id = watcher;
  watcher = null;
  try {
    await plugin('BackgroundGeolocation').removeWatcher({ id });
  } catch {} // nothing more to stop
}

// ---- Google sign-in through the phone's browser and back (S2) ----
// Google refuses sign-in inside a web view. The PKCE verifier stays in this page's storage, so only this app can finish the sign-in.
export const APP_RETURN = 'com.ippe.attendance://auth';

/** The code in a return address, or null. Only the exact address counts, and only a code in the shape Supabase makes. */
export function returnCode(url) {
  if (typeof url !== 'string' || !url.startsWith(`${APP_RETURN}?`)) return null;
  const code = new URLSearchParams(url.slice(APP_RETURN.length + 1)).get('code');
  return /^[\w-]{10,128}$/.test(code ?? '') ? code : null;
}

export async function signInApp(sb) {
  const { data, error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: APP_RETURN, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } },
  });
  if (error) throw error;
  if (!/^https:\/\//.test(data?.url ?? '')) throw new Error('bad_sign_in_address');
  await plugin('Browser').open({ url: data.url });
}

/** The app was opened with an address. true when it was our sign-in coming back and the session is made. */
export async function finishSignIn(sb, url) {
  const code = returnCode(url);
  if (!code) return false;
  const { error } = await sb.auth.exchangeCodeForSession(code);
  try {
    await plugin('Browser').close();
  } catch {} // the sheet may be gone already
  return !error;
}

/** Calls onReturn(url) whenever the phone opens the app with an address. */
export const listenForReturn = (onReturn) => plugin('App').addListener('appUrlOpen', ({ url }) => onReturn(url));

// ---- screens ----
// HR's panel is on the website (S4): in the app HR keeps the screens that are about themselves.
const HR_IN_APP = ['dashboard', 'my', 'history', 'holidays', 'policies', 'app'];
export const appSections = (role, ids, app) => (app && role === 'hr' ? ids.filter((id) => HR_IN_APP.includes(id)) : ids);

// ---- new versions (S1) ----
const parts = (v) => (/^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null);
export function newerVersion(latest, current) {
  const a = parts(latest), b = parts(current);
  if (!a || !b) return false;
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
}

/** The site-relative link for the file version.json names, or null: the name must be exactly ippe-attendance-<version>.apk. */
export const apkLink = (v) => (parts(v?.version) && v.apk === `ippe-attendance-${v.version}.apk` ? `app/${v.apk}` : null);

export const appVersion = async () => (await plugin('App').getInfo()).version;

/** The phone's battery screen for this app (the NativeSettings plugin of the shell). */
export const openBatterySettings = () => plugin('NativeSettings').openAndroid({ option: 'battery_optimization' });
