// The "Android app" screen (js/app-page.js): the download link, the new-version note, the battery button, and its help text in index.html.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { latest, init, show } from '../js/app-page.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const flush = () => new Promise((r) => setImmediate(r));
const node = () => ({ hidden: false, textContent: '', href: '', fns: [], addEventListener(t, f) { this.fns.push(f); }, click() { this.fns.forEach((f) => f()); }, setAttribute() {} });
let nodes, fetched, answer, opened;
const json = (o, ok = true) => ({ ok, json: async () => o });

beforeEach(() => {
  nodes = new Map();
  fetched = [];
  opened = [];
  answer = json({ version: '1.0.4', apk: 'ippe-attendance-1.0.4.apk' });
  globalThis.document = { querySelector: (s) => (nodes.has(s) ? nodes.get(s) : nodes.set(s, node()).get(s)) };
  globalThis.fetch = async (u, o) => (fetched.push([u, o]), typeof answer === 'function' ? answer() : answer);
});
afterEach(() => { delete globalThis.fetch; delete globalThis.Capacitor; });
const asApp = (version = '1.0.3', settings = { openAndroid: async (a) => opened.push(a) }) => {
  globalThis.Capacitor = { isNativePlatform: () => true, registerPlugin: (n) => ({ App: { getInfo: async () => ({ version }) }, NativeSettings: settings }[n]) };
};

test('AG-01 latest() reads app/version.json from this site and returns the version and a link, or null when anything is off', async () => {
  assert.deepEqual(await latest(), { version: '1.0.4', href: 'app/ippe-attendance-1.0.4.apk' });
  assert.equal(fetched[0][0], 'app/version.json');
  for (const bad of [json({}, false), json({ version: '1.0.4', apk: 'https://evil.example/a.apk' }), json({ version: 'x', apk: 'ippe-attendance-x.apk' }), json(null)]) {
    answer = bad;
    assert.equal(await latest(), null);
  }
  answer = () => { throw new Error('offline'); };
  assert.equal(await latest(), null);
  answer = { ok: true, json: async () => { throw new Error('not json'); } };
  assert.equal(await latest(), null);
});

test('AG-02 the screen shows the download link when a file is published, and says so in words when it is not', async () => {
  await show();
  assert.equal(nodes.get('#app-get-link').href, 'app/ippe-attendance-1.0.4.apk');
  assert.equal(nodes.get('#app-get-link').hidden, false);
  assert.match(nodes.get('#app-get-link').textContent, /Download IPPE Attendance 1\.0\.4/);
  answer = json({}, false);
  await show();
  assert.equal(nodes.get('#app-get-link').hidden, true);
  assert.match(nodes.get('#app-get-note').textContent, /not published yet/);
});

test('AG-03 in the app, a newer version shows the update note; the same or an older one does not; the website never asks', async () => {
  asApp('1.0.3');
  init();
  await flush();
  assert.equal(nodes.get('#app-update').hidden, false);
  nodes.set('#app-update', node());
  asApp('1.0.4');
  init();
  await flush();
  assert.equal(nodes.get('#app-update').hidden, true, 'the same version: no note');
  delete globalThis.Capacitor;
  fetched.length = 0;
  init();
  await flush();
  assert.equal(fetched.length, 0, 'on the website nothing is fetched at start-up');
});

test('AG-04 a failing version check leaves the app working and the note hidden', async () => {
  asApp('1.0.3');
  answer = () => { throw new Error('offline'); };
  document.querySelector('#app-update').hidden = false; // shown by a stale earlier check
  init();
  await flush();
  assert.equal(nodes.get('#app-update').hidden, true);
});

test('AG-05 the battery button shows only in the app and opens the phone\'s battery settings; if that fails it says where to go', async () => {
  init();
  await flush();
  assert.equal(nodes.get('#app-battery').hidden, true, 'a website has no phone settings to open');
  nodes.clear();
  asApp();
  init();
  await show();
  assert.equal(nodes.get('#app-battery').hidden, false);
  nodes.get('#app-battery').click();
  await flush();
  assert.deepEqual(opened, [{ option: 'battery_optimization' }]);
  nodes.clear();
  asApp('1.0.3', { openAndroid: async () => { throw new Error('no'); } });
  init();
  nodes.get('#app-battery').click();
  await flush();
  assert.match(nodes.get('#app-get-note').textContent, /Settings/);
});

test('AG-06 index.html: the Android app screen has a heading, the five brands, the do-not-swipe rule, and a labelled battery button', () => {
  const sec = html.match(/<section id="sec-app"[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.match(sec, /<h2 id="h-app" tabindex="-1">/);
  for (const brand of ['Xiaomi', 'Vivo', 'Oppo', 'Realme', 'Samsung']) assert.match(sec, new RegExp(brand));
  assert.match(sec, /No restrictions|Unrestricted/);
  assert.match(sec, /swipe/i);
  assert.match(sec, /<a id="app-get-link"[^>]*hidden/);
  assert.match(sec, /<button id="app-battery"[^>]*type="button"[^>]*hidden|<button id="app-battery"[^>]*hidden/);
  assert.match(sec, /iPhone/);
  assert.match(html, /<p id="app-update"[^>]*hidden[^>]*role="status"|<p id="app-update"[^>]*role="status"[^>]*hidden/);
  assert.match(html, /<a id="nav-app" href="#app">/);
});
