// The Android app's side of the website (Spec S, S-F1): detecting the app, the location service while checked in, signing in through the
// phone's browser and back, which screens HR sees, and the new-version note. The native shell is faked: window.Capacitor with plugins.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { inApp, startTracking, stopTracking, APP_RETURN, returnCode, signInApp, finishSignIn, appSections, newerVersion, apkLink, PING_MS } from '../js/app-mode.js';

const flush = () => new Promise((r) => setImmediate(r));
let plugins, calls, readings, push;

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-16T05:00:00Z') });
  calls = [];
  readings = [];
  push = null;
  plugins = {
    BackgroundGeolocation: {
      addWatcher: async (opts, cb) => (calls.push(['addWatcher', opts]), (push = cb), 'w1'),
      removeWatcher: async (a) => calls.push(['removeWatcher', a]),
    },
    Browser: { open: async (a) => calls.push(['open', a]), close: async () => calls.push(['close']) },
    App: { getInfo: async () => ({ version: '1.0.3' }) },
  };
  globalThis.Capacitor = { isNativePlatform: () => true, registerPlugin: (n) => plugins[n] };
});
afterEach(async () => {
  await stopTracking();
  mock.timers.reset();
  delete globalThis.Capacitor;
});
const reading = (o = {}) => ({ latitude: 12.97, longitude: 77.59, accuracy: 20, simulated: false, ...o });

test('AP-01 the page knows it is inside the app only when the native shell says so', () => {
  assert.equal(inApp(), true);
  globalThis.Capacitor = { isNativePlatform: () => false };
  assert.equal(inApp(), false, 'a browser that loaded Capacitor is still a website');
  globalThis.Capacitor = {};
  assert.equal(inApp(), false);
  delete globalThis.Capacitor;
  assert.equal(inApp(), false);
  globalThis.Capacitor = { isNativePlatform: () => { throw new Error('x'); } };
  assert.equal(inApp(), false);
});

test('AP-02 tracking starts one watcher with the fixed notification text and asks for permission', async () => {
  await startTracking((p) => readings.push(p));
  await startTracking((p) => readings.push(p)); // a second start while running adds nothing
  const adds = calls.filter(([c]) => c === 'addWatcher');
  assert.equal(adds.length, 1);
  assert.equal(adds[0][1].backgroundMessage, 'IPPE Attendance is checking your location while you are checked in.');
  assert.equal(adds[0][1].backgroundTitle, 'IPPE Attendance');
  assert.equal(adds[0][1].requestPermissions, true);
});

test('AP-03 a reading becomes { lat, lng, accuracy }; at most one goes on per 2 minutes; fake (mock) readings are dropped', async () => {
  await startTracking((p) => readings.push(p));
  push(reading());
  assert.deepEqual(readings, [{ lat: 12.97, lng: 77.59, accuracy: 20 }]);
  push(reading({ latitude: 13 }));
  assert.equal(readings.length, 1, 'inside 2 minutes: dropped');
  mock.timers.tick(PING_MS - 1);
  push(reading());
  assert.equal(readings.length, 1);
  mock.timers.tick(1);
  push(reading({ simulated: true }));
  assert.equal(readings.length, 1, 'a mock location is never sent');
  push(reading({ latitude: 13.5 }));
  assert.equal(readings.length, 2, 'the dropped mock reading did not use up the 2 minutes');
  push(null, { code: 'NOT_AUTHORIZED' });
  push(undefined);
  assert.equal(readings.length, 2, 'an error or an empty callback sends nothing');
  push({ latitude: 'x', longitude: 1, accuracy: 1 });
  push({ latitude: 91, longitude: 1, accuracy: 1 });
  assert.equal(readings.length, 2, 'nonsense positions are dropped');
});

test('AP-04 stopping removes the watcher; stopping while it is still starting removes it when it arrives; start works again after', async () => {
  await startTracking(() => {});
  await stopTracking();
  assert.deepEqual(calls.filter(([c]) => c === 'removeWatcher'), [['removeWatcher', { id: 'w1' }]]);
  await stopTracking(); // nothing running: no second remove
  assert.equal(calls.filter(([c]) => c === 'removeWatcher').length, 1);
  let release;
  plugins.BackgroundGeolocation.addWatcher = (opts, cb) => new Promise((r) => (release = () => r('w2')));
  const starting = startTracking(() => {});
  await stopTracking(); // checked out before the service finished starting
  release();
  await starting;
  assert.deepEqual(calls.filter(([c]) => c === 'removeWatcher').at(-1), ['removeWatcher', { id: 'w2' }]);
  plugins.BackgroundGeolocation.addWatcher = async (opts, cb) => (calls.push(['addWatcher', opts]), (push = cb), 'w3');
  await startTracking(() => readings.push(1));
  push(reading());
  assert.equal(readings.length, 1, 'the 2-minute clock starts over with each start');
});

test('AP-05 a watcher that cannot start (permission refused, plugin missing) leaves no half-started state', async () => {
  plugins.BackgroundGeolocation.addWatcher = async () => { throw new Error('denied'); };
  await startTracking(() => {});
  plugins.BackgroundGeolocation.addWatcher = async (opts, cb) => (calls.push(['addWatcher', opts]), (push = cb), 'w4');
  await startTracking(() => readings.push(1));
  assert.equal(calls.filter(([c]) => c === 'addWatcher').length, 1, 'the next start tries again');
});

test('AP-06 only the exact return address, with a code in the right shape, finishes a sign-in', () => {
  assert.equal(APP_RETURN, 'com.ippe.attendance://auth');
  assert.equal(returnCode(`${APP_RETURN}?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10`), '0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10');
  for (const bad of [
    'com.evil.app://auth?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10',
    'com.ippe.attendance://authx?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10',
    'com.ippe.attendance://auth/../x?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10',
    'https://ippe-attendance.pages.dev/?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10',
    `${APP_RETURN}`,
    `${APP_RETURN}?code=`,
    `${APP_RETURN}?code=<script>alert(1)</script>`,
    `${APP_RETURN}?error=access_denied`,
    `${APP_RETURN}?code=short`,
    '', null, undefined, 7,
  ]) assert.equal(returnCode(bad), null, String(bad));
});

test('AP-07 signing in opens Google in the phone\'s browser with PKCE, and never inside the page', async () => {
  const seen = [];
  const sb = { auth: { signInWithOAuth: async (a) => (seen.push(a), { data: { url: 'https://accounts.google.com/o/oauth2/auth?x=1' }, error: null }) } };
  await signInApp(sb);
  assert.equal(seen[0].provider, 'google');
  assert.equal(seen[0].options.redirectTo, APP_RETURN);
  assert.equal(seen[0].options.skipBrowserRedirect, true);
  assert.deepEqual(calls.at(-1), ['open', { url: 'https://accounts.google.com/o/oauth2/auth?x=1' }]);
  await assert.rejects(() => signInApp({ auth: { signInWithOAuth: async () => ({ data: null, error: new Error('no') }) } }), /no/);
  await assert.rejects(() => signInApp({ auth: { signInWithOAuth: async () => ({ data: { url: 'javascript:alert(1)' }, error: null }) } }));
  assert.equal(calls.filter(([c]) => c === 'open').length, 1, 'a non-https address is never opened');
});

test('AP-08 coming back: the code is exchanged, the browser sheet closes; anything else is ignored', async () => {
  const ex = [];
  const sb = { auth: { exchangeCodeForSession: async (c) => (ex.push(c), { error: null }) } };
  assert.equal(await finishSignIn(sb, `${APP_RETURN}?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10`), true);
  assert.deepEqual(ex, ['0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10']);
  assert.deepEqual(calls.at(-1), ['close']);
  assert.equal(await finishSignIn(sb, 'com.evil://auth?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10'), false);
  assert.equal(ex.length, 1, 'a foreign address exchanges nothing');
  assert.equal(await finishSignIn({ auth: { exchangeCodeForSession: async () => ({ error: new Error('x') }) } }, `${APP_RETURN}?code=0f3c9a2e-1b4d-4c8e-9a7f-2d6b5e4c3a10`), false, 'a refused code is a failed sign-in');
});

test('AP-09 in the app HR sees only their own screens, not the HR panel; everyone else is unchanged; the website is unchanged', () => {
  const ALL = ['dashboard', 'my', 'mark', 'reports', 'payroll', 'late', 'people', 'departments', 'codes', 'workhours', 'requests', 'zones', 'history', 'holidays', 'balances', 'policies', 'audit'];
  assert.deepEqual(appSections('hr', ALL, true), ['dashboard', 'my', 'history', 'holidays', 'policies']); // ALL has no 'app' here; the real list below has it
  assert.deepEqual(appSections('hr', [...ALL, 'app'], true), ['dashboard', 'my', 'history', 'holidays', 'policies', 'app']);
  assert.deepEqual(appSections('hr', ALL, false), ALL);
  assert.deepEqual(appSections('supervisor', ALL, true), ALL);
  assert.deepEqual(appSections('employee', ALL, true), ALL);
});

test('AP-10 a newer version is a bigger number part by part; garbage is never newer', () => {
  assert.equal(newerVersion('1.0.4', '1.0.3'), true);
  assert.equal(newerVersion('1.0.10', '1.0.9'), true, 'numbers, not text');
  assert.equal(newerVersion('1.1.0', '1.0.99'), true);
  assert.equal(newerVersion('2.0.0', '1.9.9'), true);
  assert.equal(newerVersion('1.0.3', '1.0.3'), false);
  assert.equal(newerVersion('1.0.2', '1.0.3'), false);
  for (const bad of ['', 'x', '1.0', '1.0.3.4', null, undefined, '1.0.3-beta']) {
    assert.equal(newerVersion(bad, '1.0.3'), false, String(bad));
    assert.equal(newerVersion('1.0.4', bad), false, String(bad));
  }
});

test('AP-11 the download link is made only from a file name in the expected shape, on this site', () => {
  assert.equal(apkLink({ version: '1.0.4', apk: 'ippe-attendance-1.0.4.apk' }), 'app/ippe-attendance-1.0.4.apk');
  for (const bad of [
    { version: '1.0.4', apk: '../evil.apk' },
    { version: '1.0.4', apk: 'https://evil.example/x.apk' },
    { version: '1.0.4', apk: 'ippe-attendance-1.0.5.apk' },
    { version: '1.0.4', apk: 'ippe-attendance-1.0.4.apk?x=1' },
    { version: '1.0.4' }, { apk: 'ippe-attendance-1.0.4.apk' }, null, 'x',
  ]) assert.equal(apkLink(bad), null, JSON.stringify(bad));
});
