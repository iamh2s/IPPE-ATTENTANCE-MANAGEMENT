// Spec Q3 gaps found by a mutation pass (tester, 30 Dec 2026): none of these breaks failed a test in tests/my-zones.test.js.
// The screen's own code (js/my-zones.js) runs for real; the server's answer, the phone's position and the map module are stand-ins, as there.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/my-zones.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__mg.rpc(...a); export const state = {};'), shortCircuit: true };
      if (c.parentURL.includes('/js/my-zones.js') && s === './map.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const pinsMap = async () => ({ zones() {}, pins() {}, fitAll() {} });'), shortCircuit: true };
      return next(s, c);
    }`),
);

const { zoneLine, init } = await import('../js/my-zones.js');
const { distanceM } = await import('../js/geo.js');
const HQ = { name: 'Head office', lat: 12.9716, lng: 77.5946, radius_m: 150 };

class N {
  constructor() { this.attrs = {}; this.fns = {}; this.textContent = ''; this.hidden = false; this.dataset = {}; }
  focus() {}
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  click() { return Promise.all((this.fns.click ?? []).map((f) => f())); }
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

let page, reads;
beforeEach(() => {
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  page['#zm-again'].hidden = true;
  page['#zm-map'].hidden = true;
  globalThis.document = { querySelector: (s) => page[s], getElementById: (s) => page[`#${s}`] };
  reads = []; // each call to the phone's location is kept until the test answers it
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { geolocation: { getCurrentPosition: (ok) => reads.push(ok) } } });
  globalThis.__mg = { rpc: async () => ({ zones: [HQ], on_od_today: false }) };
});
const answer = (i = 0) => reads[i]({ coords: { latitude: HQ.lat, longitude: HQ.lng, accuracy: 12.3 } });

test('MQ-01 while the phone is still finding the location the line says so, and then gives the answer', async () => {
  init();
  const opening = page['#zm-open'].click();
  await flush();
  assert.equal(page['#zm-line'].textContent, 'Finding your location...');
  answer();
  await opening;
  assert.match(page['#zm-line'].textContent, /^You are inside Head office \(±13 m\)\./);
});

test('MQ-02 pressing Check again while a read is running does not start a second read (one location request at a time)', async () => {
  init();
  const opening = page['#zm-open'].click();
  await flush();
  await page['#zm-again'].click();
  await page['#zm-again'].click();
  assert.equal(reads.length, 1, 'the phone is asked once');
  answer();
  await opening;
  const again = page['#zm-again'].click();
  await flush();
  assert.equal(reads.length, 2, 'and again once the first has finished');
  answer(1);
  await again;
});

test('MQ-03 a position exactly on a zone\'s edge is inside it, as the server decides (distance <= radius)', () => {
  const pos = { lat: HQ.lat + 0.001, lng: HQ.lng, accuracy: 10 };
  const zone = { ...HQ, radius_m: distanceM(pos.lat, pos.lng, HQ.lat, HQ.lng) };
  assert.match(zoneLine({ zones: [zone], pos, onOd: false }), /^You are inside Head office /);
  assert.match(zoneLine({ zones: [{ ...zone, radius_m: zone.radius_m - 1e-6 }], pos, onOd: false }), /outside Head office/);
});

test('MQ-04 the check-in screen starts the Show my zones button (its init calls my-zones init), or the card is a dead button', () => {
  const src = readFileSync(new URL('../js/checkin.js', import.meta.url), 'utf8');
  assert.match(src, /^import \{ init as initZones \} from '\.\/my-zones\.js';$/m);
  assert.match(src, /^export function init\([^)]*\) \{[^]*?^\s*initZones\(\);/m);
});
