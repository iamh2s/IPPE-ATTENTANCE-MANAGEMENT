// The "Android app" screen: where to get the app, a note when the installed app is out of date, and the battery-settings button.
// The files come from this site's app/ folder (version.json and the APK, put there by the release build).
import { $ } from './dom.js';
import { inApp, apkLink, newerVersion, appVersion, openBatterySettings } from './app-mode.js';

/** { version, href } for the published app, or null when nothing valid is published or the site cannot be reached. */
export async function latest() {
  try {
    const res = await fetch('app/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const v = await res.json();
    const href = apkLink(v);
    return href ? { version: v.version, href } : null;
  } catch {
    return null;
  }
}

async function checkUpdate() {
  try {
    const [now, mine] = await Promise.all([latest(), appVersion()]);
    $('#app-update').hidden = !(now && newerVersion(now.version, mine));
  } catch {
    $('#app-update').hidden = true; // a failed check never gets in the way
  }
}

export function init() {
  $('#app-battery').hidden = !inApp();
  $('#app-battery').addEventListener('click', async () => {
    try {
      await openBatterySettings();
    } catch {
      $('#app-get-note').textContent = "Your phone's battery settings could not be opened. Open Settings, then Battery, find IPPE Attendance and choose No restrictions.";
    }
  });
  if (inApp()) checkUpdate();
}

export async function show() {
  $('#app-battery').hidden = !inApp();
  const now = await latest();
  $('#app-get-link').hidden = !now;
  if (now) {
    $('#app-get-link').href = now.href;
    $('#app-get-link').textContent = `Download IPPE Attendance ${now.version} (Android app)`;
    $('#app-get-note').textContent = '';
  } else {
    $('#app-get-note').textContent = 'The app file is not published yet. Ask HR when it will be ready.';
  }
}
