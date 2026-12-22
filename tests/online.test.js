// The offline notice (js/online.js): shown while the browser says it has no connection, gone when it is back.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let node, listeners, online;
beforeEach(() => {
  node = { textContent: '' };
  listeners = {};
  online = true;
  globalThis.document = { querySelector: (s) => (s === '#offline' ? node : null) };
  globalThis.addEventListener = (t, f) => (listeners[t] = f);
  Object.defineProperty(globalThis, 'navigator', { value: { get onLine() { return online; } }, configurable: true });
});
const MSG = "You are offline. Changes won't save until the connection is back.";

test('OL-01 online at start: no notice', async () => {
  const { watch } = await import('../js/online.js?a');
  watch();
  assert.equal(node.textContent, '');
});

test('OL-02 offline at start shows the notice; the offline and online events show and clear it', async () => {
  online = false;
  const { watch } = await import('../js/online.js?b');
  watch();
  assert.equal(node.textContent, MSG);
  online = true; listeners.online();
  assert.equal(node.textContent, '');
  online = false; listeners.offline();
  assert.equal(node.textContent, MSG);
});

test('OL-03 the page has the notice element inside the message area, and a style for it', async () => {
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /<div class="msg">[^]*<p id="offline" role="status"><\/p>[^]*<\/div>/);
  assert.match(readFileSync(new URL('../css/style.css', import.meta.url), 'utf8'), /#offline\b/);
});
