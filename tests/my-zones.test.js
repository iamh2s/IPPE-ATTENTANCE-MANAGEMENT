// Spec Q3: "Show my zones" on the dashboard (js/my-zones.js). The server's my_zones answer and the phone's position are faked; the map module
// is a recorder. What matters: nothing is asked of the map (so OpenStreetMap) before the press, the position goes nowhere, and the words are right.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/my-zones.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__mz.rpc(...a); export const state = {};'), shortCircuit: true };
      if (c.parentURL.includes('/js/my-zones.js') && s === './map.js') return { url: 'data:text/javascript,' + encodeURIComponent('globalThis.__mz.imports++; export const pinsMap = (h) => globalThis.__mz.pinsMap(h);'), shortCircuit: true };
      return next(s, c);
    }`),
);

const { zoneLine, init } = await import('../js/my-zones.js');
const OD = { from: '10:00', to: '16:00' }; // my_zones: an approved OD today, in HH:MM
const HQ = { name: 'Head office', lat: 12.9716, lng: 77.5946, radius_m: 150 };
const SITE = { name: 'Site B', lat: 13.05, lng: 80.2, radius_m: 300 };
const M = 111194.93; // metres in a degree of latitude
const north = (m) => ({ lat: HQ.lat + m / M, lng: HQ.lng, accuracy: 13 });
const GUIDE = / The map is a guide; check-in decides\.$/;

class N {
  constructor() { this.attrs = {}; this.fns = {}; this.textContent = ''; this.hidden = false; this.dataset = {}; this.focused = 0; }
  focus() { this.focused++; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  click() { return Promise.all((this.fns.click ?? []).map((f) => f())); }
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

let page, rpcs, maps, geo, geoCalls, answer;
beforeEach(() => {
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  page['#zm-again'].hidden = true;
  page['#zm-map'].hidden = true;
  globalThis.document = { querySelector: (s) => page[s], getElementById: (s) => page[`#${s}`] };
  rpcs = [];
  maps = [];
  geoCalls = 0;
  geo = { latitude: HQ.lat, longitude: HQ.lng, accuracy: 12.3 };
  answer = { zones: [HQ, SITE], od: null };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { geolocation: { getCurrentPosition: (ok, bad) => { geoCalls++; return geo ? ok({ coords: geo }) : bad({ code: 1 }); } } } });
  globalThis.__mz = {
    imports: 0,
    rpc: async (name, args) => { rpcs.push([name, args]); if (answer instanceof Error) throw answer; return structuredClone(answer); },
    pinsMap: async (host) => {
      const m = { host, zones: null, pins: [], fits: 0, resized: 0 };
      m.api = { zones: (l, named) => { m.zones = l; m.named = named; }, pins: (l, fit) => { m.pins.push(l); m.pinFits = (m.pinFits ?? 0) + (fit === false ? 0 : 1); }, fitAll: () => m.fits++, show: () => true, resize: () => m.resized++ };
      maps.push(m);
      return m.api;
    },
  };
});

// ---------- the words ----------
test('QZ-01 inside a zone: "You are inside <zone> (±13 m)." and the guide line', () => {
  assert.equal(zoneLine({ zones: [HQ, SITE], pos: { lat: HQ.lat, lng: HQ.lng, accuracy: 13 }, od: null }), 'You are inside Head office (±13 m). The map is a guide; check-in decides.');
});

test('QZ-02 outside: about N m to the circle\'s edge of the nearest zone, not to its centre', () => {
  const line = zoneLine({ zones: [HQ, SITE], pos: north(390), od: null });
  assert.match(line, /^You are about 240 m outside Head office \(±13 m\)\./);
  assert.match(line, GUIDE);
  assert.match(zoneLine({ zones: [HQ], pos: north(150 + 1500), od: null }), /about 1\.5 km outside Head office/);
  assert.match(zoneLine({ zones: [HQ], pos: north(150.2), od: null }), /about 1 m outside/, 'never "0 m outside"');
});

test('QZ-03 the nearest zone is named, and inside beats outside; two zones that hold the person: the nearer centre, as check-in picks', () => {
  assert.match(zoneLine({ zones: [SITE, HQ], pos: north(300), od: null }), /outside Head office/);
  const wide = { name: 'Whole campus', lat: HQ.lat + 0.0005, lng: HQ.lng, radius_m: 2000 };
  assert.match(zoneLine({ zones: [wide, HQ], pos: north(10), od: null }), /^You are inside Head office /, 'the centre nearer to the person');
  assert.match(zoneLine({ zones: [HQ, { ...HQ, name: 'Edge', lat: HQ.lat + 0.001 }], pos: north(5), od: null }), /inside Head office/);
});

test('QZ-04 location off: only the zones are shown, with what to do; no position, no distance', () => {
  for (const error of ['denied', 'timeout', 'unavailable']) {
    const line = zoneLine({ zones: [HQ], pos: { error }, od: null });
    assert.match(line, /^Your location is off, so only the zones are shown\. /);
    assert.doesNotMatch(line, /inside|outside/);
    assert.match(line, GUIDE);
  }
  assert.match(zoneLine({ zones: [HQ], pos: { error: 'denied' }, od: null }), /Allow location for this site/);
});

test('QZ-04b a fix too rough for check-in (over 150 m, the server\'s limit) never claims inside or outside: it says to move and check again', () => {
  const rough = (accuracy, lat = HQ.lat) => zoneLine({ zones: [HQ], pos: { lat, lng: HQ.lng, accuracy }, od: null });
  assert.equal(rough(151), 'Your location is too rough for check-in (±151 m). Move somewhere with a clear view of the sky and press Check again.');
  assert.doesNotMatch(rough(300), /inside|outside/);
  assert.doesNotMatch(rough(151, north(900).lat), /inside|outside/, 'far from the zone too');
  assert.match(rough(150), /^You are inside Head office \(±150 m\)/, 'exactly 150 m is still usable, as accuracyOk says');
  assert.match(zoneLine({ zones: [HQ], pos: { lat: HQ.lat, lng: HQ.lng }, od: null }), /^Your location is too rough for check-in\. /, 'no accuracy at all is not usable either');
  assert.match(zoneLine({ zones: [HQ], pos: { lat: HQ.lat, lng: HQ.lng, accuracy: 300 }, od: OD }), /^OD today, 10:00 AM to 4:00 PM: check-in works anywhere in this time\. After 4:00 PM, be inside a work zone or you are checked out\. /, 'on OD the window comes first, then where you are');
  assert.match(zoneLine({ zones: [], pos: { lat: HQ.lat, lng: HQ.lng, accuracy: 300 }, od: null }), /^No work zones/);
});

test('QZ-05 no zones: said in words; and OD: you can check in anywhere, even with zones or no position', () => {
  assert.match(zoneLine({ zones: [], pos: north(0), od: null }), /^No work zones are set for you yet\./);
  assert.match(zoneLine({ zones: [HQ], pos: north(900), od: OD }), /^OD today, 10:00 AM to 4:00 PM: check-in works anywhere in this time\. After 4:00 PM, be inside a work zone or you are checked out\. You are about 750 m outside Head office/);
  assert.match(zoneLine({ zones: [], pos: { error: 'denied' }, od: OD }), /^OD today, 10:00 AM to 4:00 PM/);
  assert.match(zoneLine({ zones: [HQ], pos: north(0), od: { from: null, to: null } }), /^OD today: check-in works anywhere all day\./, 'an old OD without times is the whole day');
});

test('QZ-06 a name with markup is only words', () => {
  assert.match(zoneLine({ zones: [{ ...HQ, name: '<img src=x onerror=alert(1)>' }], pos: north(0), od: null }), /^You are inside <img src=x onerror=alert\(1\)> /);
});

// ---------- the screen ----------
test('QZ-07 until the button is pressed nothing is asked of the server, the phone or the map code', async () => {
  init();
  await flush();
  assert.deepEqual(rpcs, []);
  assert.equal(globalThis.__mz.imports, 0, 'the map module is not even imported');
  assert.equal(maps.length, 0);
  assert.equal(geoCalls, 0);
  assert.equal(page['#zm-map'].hidden, true);
});

test('QZ-08 pressing it asks for my_zones with nothing, imports the map once, draws each zone and the person, and says where they are', async () => {
  init();
  await page['#zm-open'].click();
  await flush();
  assert.deepEqual(rpcs, [['my_zones', undefined]]);
  assert.equal(globalThis.__mz.imports, 1);
  assert.equal(maps.length, 1);
  assert.equal(maps[0].host, page['#zm-map']);
  assert.deepEqual(maps[0].zones.map((z) => [z.name, z.radius_m, z.active]), [['Head office', 150, true], ['Site B', 300, true]]);
  assert.deepEqual(maps[0].pins.at(-1).map((p) => [p.lat, p.lng, p.dot]), [[HQ.lat, HQ.lng, true]]);
  assert.match(maps[0].pins.at(-1)[0].label, /^You are here \(±13 m\)$/);
  assert.ok(maps[0].fits >= 1, 'the view takes in the zones and the person');
  assert.equal(page['#zm-map'].hidden, false);
  assert.equal(page['#zm-open'].hidden, true);
  assert.equal(page['#zm-again'].hidden, false);
  assert.equal(page['#zm-line'].textContent, 'You are inside Head office (±13 m). The map is a guide; check-in decides.');
});

test('QZ-09 the position stays on the phone: the only request in the whole visit is my_zones, with no arguments, even after Check again', async () => {
  init();
  await page['#zm-open'].click();
  await flush();
  await page['#zm-again'].click();
  await flush();
  assert.deepEqual(rpcs, [['my_zones', undefined], ]);
  assert.doesNotMatch(readFileSync(new URL('../js/my-zones.js', import.meta.url), 'utf8').replace(/(^|\s)\/\/[^\n]*/gm, '$1'), /fetch\(|sendBeacon|XMLHttpRequest|localStorage|sessionStorage|rpc\([^)]*pos/);
});

test('QZ-10 Check again reads the position again, moves the dot and rewrites the line; the map is not made twice', async () => {
  init();
  await page['#zm-open'].click();
  await flush();
  geo = { latitude: north(390).lat, longitude: HQ.lng, accuracy: 9 };
  await page['#zm-again'].click();
  await flush();
  assert.equal(geoCalls, 2);
  assert.equal(maps.length, 1);
  assert.match(page['#zm-line'].textContent, /^You are about 240 m outside Head office \(±9 m\)\./);
  assert.equal(maps[0].pins.length, 2);
});

test('QZ-11 location off: the zones are still drawn, no dot, and the line says so', async () => {
  geo = null;
  init();
  await page['#zm-open'].click();
  await flush();
  assert.equal(maps[0].zones.length, 2);
  assert.deepEqual(maps[0].pins.at(-1), []);
  assert.match(page['#zm-line'].textContent, /^Your location is off, so only the zones are shown\./);
});

test('QZ-12 no zones and OD today are said in words, and the map still opens', async () => {
  answer = { zones: [], od: null };
  init();
  await page['#zm-open'].click();
  await flush();
  assert.match(page['#zm-line'].textContent, /^No work zones are set for you yet\./);
  assert.equal(maps[0].zones.length, 0);
  answer = { zones: [HQ], od: OD };
  await page['#zm-open'].click();
  await page['#zm-again'].click();
  await flush();
  assert.match(page['#zm-line'].textContent, /^OD today, 10:00 AM to 4:00 PM: check-in works anywhere/);
});

test('QZ-13 if the map cannot load, the box stays hidden, a note says so, and the words still answer', async () => {
  globalThis.__mz.pinsMap = async () => { throw new Error('map_unavailable'); };
  init();
  await page['#zm-open'].click();
  await flush();
  assert.equal(page['#zm-map'].hidden, true);
  assert.match(page['#zm-note'].textContent, /map could not be loaded.*words below/i);
  assert.match(page['#zm-line'].textContent, /^You are inside Head office/);
  await page['#zm-again'].click(); // must not throw with no map
  await flush();
});

test('QZ-14 if my_zones is refused (rate limit, signed out) nothing opens and the button stays for another try', async () => {
  answer = Object.assign(new Error('rate_limited'), { code: 'rate_limited' });
  init();
  await page['#zm-open'].click();
  await flush();
  assert.equal(maps.length, 0);
  assert.equal(page['#zm-open'].hidden, false);
  assert.equal(page['#zm-map'].hidden, true);
  assert.match(page['#alert'].textContent, /too many requests/i, 'said in the alert line');
  assert.equal(geoCalls, 0, 'the phone is not asked either');
});

// ---------- the page ----------
test('QZ-15 index.html: a button, a labelled map box (hidden), a status line for the words, a Check again button (hidden)', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<button id="zm-open" type="button" class="btn">Show my zones<\/button>/);
  assert.match(html, /<div id="zm-map" class="map" role="region" aria-label="[^"]*your work zones[^"]*" hidden><\/div>/i);
  assert.match(html, /<p id="zm-note" class="note"><\/p>/);
  assert.match(html, /<p id="zm-line" class="note" role="status"><\/p>/);
  assert.match(html, /<button id="zm-again" type="button" class="btn" hidden>Check again<\/button>/);
});

test('QZ-16 the map code is reached only by a dynamic import in js/my-zones.js, so the check-in screen has no static path to it', () => {
  const read = (f) => readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8');
  const src = read('my-zones.js');
  assert.deepEqual([...src.matchAll(/^import[^'"]*from '\.\/(map[\w-]*\.js)'/gm)], [], 'no static import of the map');
  assert.equal([...src.matchAll(/import\('\.\/map\.js'\)/g)].length, 1);
  const closure = (file, seen = new Set()) => (seen.has(file) ? seen : (seen.add(file), [...read(file).matchAll(/^import[^'"]*from '\.\/([\w-]+\.js)'/gm)].forEach((m) => closure(m[1], seen)), seen));
  assert.deepEqual([...closure('checkin.js')].filter((f) => /^map/.test(f)), []);
  assert.ok(closure('checkin.js').has('my-zones.js'), 'the card starts the button');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|\.style\b/);
});

test('QZ-17 with a rough fix the dot still shows, and the line says so', async () => {
  geo = { latitude: HQ.lat, longitude: HQ.lng, accuracy: 300 };
  init();
  await page['#zm-open'].click();
  await flush();
  assert.match(page['#zm-line'].textContent, /^Your location is too rough for check-in \(±300 m\)\. Move somewhere with a clear view of the sky and press Check again\.$/);
  assert.deepEqual(maps[0].pins.at(-1).map((p) => [p.lat, p.lng]), [[HQ.lat, HQ.lng]]);
});

test('QZ-18 one press of Show my zones or Check again is one fit of the view (over every zone and the dot), never a second one on the dot alone', async () => {
  init();
  await page['#zm-open'].click();
  await flush();
  assert.equal(maps[0].pinFits, 0, 'the dot never fits the view by itself');
  assert.equal(maps[0].fits, 1);
  await page['#zm-again'].click();
  await flush();
  assert.equal(maps[0].pinFits, 0);
  assert.equal(maps[0].fits, 2);
});

test('QZ-19 zone names are always on in this map', async () => {
  init();
  await page['#zm-open'].click();
  await flush();
  assert.equal(maps[0].named, true);
});

test('QZ-20 when "Show my zones" hides itself, focus moves to "Check again" (it does not fall to the page); and only then', async () => {
  init();
  await page['#zm-open'].click();
  await flush();
  assert.equal(page['#zm-again'].focused, 1);
  assert.equal(page['#zm-again'].hidden, false, 'shown before it is focused');
  await page['#zm-again'].click();
  await flush();
  assert.equal(page['#zm-again'].focused, 1, 'Check again keeps focus by itself');
});

test('QZ-21 if my_zones is refused the button stays and keeps focus: nothing is moved', async () => {
  answer = Object.assign(new Error('rate_limited'), { code: 'rate_limited' });
  init();
  await page['#zm-open'].click();
  await flush();
  assert.equal(page['#zm-again'].focused, 0);
});
