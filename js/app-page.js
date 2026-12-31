// The "Android app" screen: the battery-settings button (only the app has a phone's settings to open). The download link is plain HTML
// to the GitHub releases page: no version check from the page, so the page's connect-src stays as it is.
import { $ } from './dom.js';
import { inApp, openBatterySettings } from './app-mode.js';

export function init() {
  $('#app-battery').hidden = !inApp();
  $('#app-battery').addEventListener('click', async () => {
    try {
      await openBatterySettings();
    } catch {
      $('#app-get-note').textContent = "Your phone's battery settings could not be opened. Open Settings, then Battery, find IPPE Attendance and choose No restrictions.";
    }
  });
}

export const show = () => {
  $('#app-battery').hidden = !inApp();
};
