// The "Android app" screen (js/app-page.js): the battery button, and its help text and download link in index.html.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { init, show } from '../js/app-page.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const flush = () => new Promise((r) => setImmediate(r));
const node = () => ({ hidden: false, textContent: '', fns: [], addEventListener(t, f) { this.fns.push(f); }, click() { this.fns.forEach((f) => f()); } });
let nodes, opened;

beforeEach(() => {
  nodes = new Map();
  opened = [];
  globalThis.document = { querySelector: (s) => (nodes.has(s) ? nodes.get(s) : nodes.set(s, node()).get(s)) };
});
afterEach(() => { delete globalThis.Capacitor; });
const asApp = (plugin = { openSettings: async () => opened.push('settings') }) => {
  globalThis.Capacitor = { isNativePlatform: () => true, registerPlugin: (n) => ({ BackgroundGeolocation: plugin }[n]) };
};

test('AG-01 the battery button shows only in the app and opens this app\'s page in the phone\'s settings', async () => {
  init();
  show();
  assert.equal(nodes.get('#app-battery').hidden, true, 'a website has no phone settings to open');
  nodes.clear();
  asApp();
  init();
  show();
  assert.equal(nodes.get('#app-battery').hidden, false);
  nodes.get('#app-battery').click();
  await flush();
  assert.deepEqual(opened, ['settings']);
});

test('AG-02 if the battery screen cannot be opened, a note says where to go', async () => {
  asApp({ openSettings: async () => { throw new Error('no'); } });
  init();
  nodes.get('#app-battery').click();
  await flush();
  assert.match(nodes.get('#app-get-note').textContent, /Settings/);
});

test('AG-03 index.html: the Android app screen has a heading, the download link to the releases page, the five brands, the do-not-swipe rule and a battery button', () => {
  const sec = html.match(/<section id="sec-app"[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.match(sec, /<h2 id="h-app" tabindex="-1">/);
  assert.match(sec, /<a id="app-get-link"[^>]*href="https:\/\/github\.com\/iamh2s\/IPPE-ATTENTANCE-MANAGEMENT\/releases\/latest"[^>]*rel="noopener noreferrer"/);
  for (const brand of ['Xiaomi', 'Vivo', 'Oppo', 'Realme', 'Samsung']) assert.match(sec, new RegExp(brand));
  assert.match(sec, /No restrictions|Unrestricted/);
  assert.match(sec, /swipe/i);
  assert.match(sec, /iPhone/);
  assert.match(sec, /<button id="app-battery"[^>]*hidden/);
  assert.match(html, /<a id="nav-app" href="#app">/);
  assert.doesNotMatch(html, /app-update/, 'no in-app version notice: the page fetches nothing from GitHub');
});
