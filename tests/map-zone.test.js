// Spec O3/O4: the map on the Zones screen. js/map.js is driven with a stand-in for Leaflet (tests/map-fake.js); js/zones.js is the real file.
// Typing the numbers always works; the map is an extra, and the two must agree. Today is pinned like the other test files.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { makeL } from './map-fake.js';

const PIN = Date.parse('2026-12-16T05:00:00Z');

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/zones.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__zm.rpc(...a); export const state = globalThis.__zm.state;'), shortCircuit: true };
      if (c.parentURL.includes('/js/map.js') && s === './map-loader.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const loadLeaflet = () => globalThis.__zm.load();'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.value = ''; this.checked = true; this.hidden = false; this.dataset = {}; this.fns = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  fire(t, ev = {}) { for (const f of this.fns[t] ?? []) f({ preventDefault() {}, ...ev }); }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  reset() {}
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
}
const textOf = (n) => (typeof n === 'string' ? n : (n.textContent ?? '') + (n.kids ?? []).map(textOf).join(''));
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

const ZONES = [
  { id: 1, name: 'Head office', lat: 12.9716, lng: 77.5946, radius_m: 150, scope: 'everyone', active: true, created_by_name: 'Hari', can_edit: true },
  { id: 2, name: '<img src=x onerror=alert(1)>', lat: 13.05, lng: 80.2, radius_m: 300, scope: 'everyone', active: false, created_by_name: 'Hari', can_edit: false },
];
let page, L, calls, loads, geo;
beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: PIN });
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  L = makeL();
  calls = [];
  loads = 0;
  geo = null;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { geolocation: { getCurrentPosition: (ok, bad) => (geo ? ok({ coords: geo }) : bad({ code: 1 })) } } });
  globalThis.__zm = {
    state: { me: { role: 'hr' } },
    load: async () => { loads++; return L; },
    rpc: async (name, args) => { calls.push([name, args]); return name === 'get_zones' ? structuredClone(ZONES) : {}; },
  };
  page['#zone-map'].hidden = true;
  page['#zone-radius'].value = '150'; // the page's own starting value
  page['#zone-form'].reset = () => ['#zone-name', '#zone-lat', '#zone-lng', '#zone-radius'].forEach((id) => (page[id].value = '')); // what a real form reset does
});
afterEach(() => mock.timers.reset());

let n = 0;
async function zones() {
  const m = await import(`../js/zones.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
  return m;
}
const map = () => L.maps[0];
const pin = () => map().all().find((l) => l.kind === 'marker');
const ring = () => map().all().find((l) => l.kind === 'circle' && l.opts.className?.includes('zone-edit'));
const overview = () => map().all().filter((l) => l.kind === 'circle' && !l.opts.className?.includes('zone-edit'));
const fields = () => [page['#zone-lat'].value, page['#zone-lng'].value, page['#zone-radius'].value];

// ---------- O2: the tile layer ----------
test('MZ-01 tiles come from OpenStreetMap with the attribution always on, the origin as referrer, and maxZoom 19', async () => {
  await zones();
  const tile = map().all().find((l) => l.kind === 'tile');
  assert.equal(tile.url, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  assert.equal(tile.opts.maxZoom, 19);
  assert.equal(tile.opts.referrerPolicy, 'strict-origin-when-cross-origin');
  assert.match(tile.opts.attribution, /© .*OpenStreetMap.* contributors/);
  assert.notEqual(map().opts.attributionControl, false, 'the credit is shown, not switched off');
});

test('MZ-02 the map is loaded when the Zones screen shows, once, and then the map box is shown; not at import', async () => {
  const m = await import(`../js/zones.js?n=${n++}`);
  assert.equal(loads, 0, 'importing the screen loads nothing');
  m.init();
  assert.equal(loads, 0, 'neither does init');
  await m.show();
  await m.show();
  await flush();
  assert.equal(loads, 1);
  assert.equal(L.maps.length, 1, 'one map, not one per visit');
  assert.equal(page['#zone-map'].hidden, false);
});

// ---------- O4: the zones on the map ----------
test('MZ-03 every visible zone is a circle with its radius; the label is a text node, so a name with markup stays text', async () => {
  await zones();
  const rings = overview();
  assert.deepEqual(rings.map((r) => [r.ll.lat, r.ll.lng, r.opts.radius]), [[12.9716, 77.5946, 150], [13.05, 80.2, 300]]);
  for (const [i, z] of ZONES.entries()) {
    const content = rings[i].tip.content;
    assert.equal(typeof content, 'object', 'a DOM node, never a string of HTML');
    assert.equal(textOf(content), z.name);
  }
  assert.match(rings[1].opts.className, /zone-ring off/, 'an inactive zone looks switched off');
  assert.match(rings[0].opts.className, /zone-ring/);
  assert.ok(!/off/.test(rings[0].opts.className));
  assert.ok(map().calls.some((c) => c[0] === 'fitBounds'), 'the map opens on the zones');
});

// ---------- O3: pin, circle and fields stay together ----------
test('MZ-04 a click on the map fills latitude and longitude (6 decimals), puts the pin there, and the circle follows the radius field', async () => {
  await zones();
  page['#zone-radius'].value = '250';
  map().click(12.345678912, 77.5);
  assert.deepEqual(fields(), ['12.345679', '77.500000', '250']);
  assert.equal(pin().opts.draggable, true);
  assert.deepEqual([pin().ll.lat, pin().ll.lng], [12.345679, 77.5]);
  assert.equal(ring().opts.radius, 250);
  assert.deepEqual([ring().ll.lat, ring().ll.lng], [12.345679, 77.5]);
});

test('MZ-05 dragging the pin moves the circle with it and, when dropped, writes the new numbers', async () => {
  await zones();
  map().click(12.5, 77.5);
  const p = pin();
  p.ll = { lat: 12.6, lng: 77.7 };
  p.fire('drag', { latlng: { lat: 12.6, lng: 77.7 } });
  assert.deepEqual([ring().ll.lat, ring().ll.lng], [12.6, 77.7], 'the circle follows while dragging');
  p.fire('dragend');
  assert.deepEqual(fields().slice(0, 2), ['12.600000', '77.700000']);
});

test('MZ-06 typing latitude, longitude or radius moves the pin and circle; a number that cannot be a place removes them', async () => {
  await zones();
  page['#zone-lat'].value = '13.1';
  page['#zone-lng'].value = '80.25';
  page['#zone-lat'].fire('input');
  assert.deepEqual([pin().ll.lat, pin().ll.lng], [13.1, 80.25]);
  assert.equal(ring().opts.radius, 150, 'the form starts at the default radius');
  page['#zone-radius'].value = '900';
  page['#zone-radius'].fire('input');
  assert.equal(ring().opts.radius, 900);
  page['#zone-lat'].value = '91';
  page['#zone-lat'].fire('input');
  assert.equal(pin(), undefined, 'latitude 91 is not a place');
  assert.equal(ring(), undefined);
  page['#zone-lat'].value = '';
  page['#zone-lat'].fire('input');
  assert.equal(pin(), undefined, 'an empty box is not zero');
  page['#zone-lat'].value = '13.1';
  page['#zone-radius'].value = '20';
  page['#zone-radius'].fire('input');
  assert.ok(pin(), 'the pin stays when only the radius is out of range');
  assert.equal(ring(), undefined, 'but a circle is only drawn for a radius the server would accept (100 to 2000)');
});

test('MZ-07 the Google Maps paste box and "Use my current location" move the pin, and the map goes to it', async () => {
  await zones();
  page['#zone-paste'].value = '12.97160, 77.59460';
  page['#zone-paste-go'].fire('click');
  assert.deepEqual([pin().ll.lat, pin().ll.lng], [12.9716, 77.5946]);
  assert.ok(map().calls.some((c) => c[0] === 'setView' && c[1].lat === 12.9716 && c[2] >= 16), 'zoomed to the place');
  geo = { latitude: 12.9, longitude: 77.6, accuracy: 20 };
  page['#zone-here'].fire('click');
  await flush();
  assert.deepEqual([pin().ll.lat, pin().ll.lng], [12.9, 77.6]);
  assert.equal(fields()[0], '12.900000');
});

test('MZ-08 a click or a drag does not move the view (the person is already looking at the place)', async () => {
  await zones();
  const before = map().calls.length;
  map().click(12.5, 77.5);
  pin().fire('dragend');
  assert.deepEqual(map().calls.slice(before).filter((c) => c[0] === 'setView'), []);
});

test('MZ-09 Edit puts the zone\'s pin and circle on the map and takes that zone out of the grey overview (no double circle); Clear removes the pin', async () => {
  await zones();
  const edit = page['#zone-table tbody'].all().find((x) => x.tag === 'button' && x.kids.includes('Edit'));
  edit.fns.click[0]();
  await flush();
  assert.deepEqual([pin().ll.lat, pin().ll.lng, ring().opts.radius], [12.9716, 77.5946, 150]);
  assert.equal(overview().length, 1, 'only the other zone stays in the overview');
  page['#zone-clear'].fire('click');
  assert.equal(pin(), undefined);
  assert.equal(overview().length, 2, 'both zones are back in the overview');
});

test('MZ-10 saving a zone redraws the map from the new list', async () => {
  await zones();
  const before = L.maps.length;
  page['#zone-name'].value = 'Site C';
  page['#zone-lat'].value = '12.5';
  page['#zone-lng'].value = '77.5';
  page['#zone-radius'].value = '200';
  page['#zone-form'].fire('submit');
  await flush();
  assert.ok(calls.some(([name]) => name === 'upsert_zone'));
  assert.equal(L.maps.length, before, 'same map');
  assert.equal(pin(), undefined, 'the form is cleared, so is the pin');
  assert.equal(overview().length, 2);
});

// ---------- the map is an extra ----------
test('MZ-11 when the map cannot be loaded, a note says so, the box stays hidden, and typing and saving a zone still work', async () => {
  globalThis.__zm.load = async () => { throw new Error('map_unavailable'); };
  await zones();
  assert.equal(page['#zone-map'].hidden, true);
  assert.match(page['#zone-map-note'].textContent, /map could not be loaded.*type the numbers/i);
  page['#zone-lat'].fire('input'); // must not throw
  page['#zone-name'].value = 'Site D';
  page['#zone-lat'].value = '12.5';
  page['#zone-lng'].value = '77.5';
  page['#zone-radius'].value = '200';
  page['#zone-form'].fire('submit');
  await flush();
  assert.deepEqual(calls.find(([name]) => name === 'upsert_zone')[1].p.name, 'Site D');
});

test('MZ-12 the page has the map box, labelled for assistive technology, and a note that the numbers still work', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="zone-map" class="map" role="region" aria-label="Zone map[^"]*" hidden><\/div>/);
  assert.match(html, /<p id="zone-map-note" class="note" role="status">[^<]*<\/p>/);
  assert.match(html, /<p id="zone-map-help" class="note">[^<]*click[^<]*drag[^<]*type the numbers[^<]*<\/p>/i);
});

test('MZ-13 map.js never builds HTML: no innerHTML, no style attribute; labels are nodes (the one string is the fixed OpenStreetMap credit)', () => {
  const src = readFileSync(new URL('../js/map.js', import.meta.url), 'utf8').replace(/(^|\s)\/\/[^\n]*/gm, '$1'); // comments only (a URL's // follows a colon)
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|\.style\b|setAttribute\(\s*['"]style/);
  assert.match(src, /const label = el\('span', \{\}, z\.name\)[\s\S]*bindTooltip\(label[,)]/);
  const tags = src.split('\n').filter((line) => /<[a-z]/i.test(line));
  assert.equal(tags.length, 1, tags.join(' | '));
  assert.match(tags[0], /attribution: '[^']*openstreetmap\.org\/copyright/);
});

test('MZ-14 no shape on the Zones map is a Tab stop without a name: circles are taken out of the Tab order, and the pin has keyboard off (the number fields and the rows are the keyboard path)', async () => {
  await zones();
  map().click(12.97, 77.59);
  const shapes = map().all().filter((l) => l.kind !== 'tile');
  assert.ok(shapes.some((l) => l.kind === 'circle' && l.opts.className.includes('zone-edit')) && shapes.some((l) => l.kind === 'circle' && !l.opts.className.includes('zone-edit')), 'both kinds of circle are drawn');
  for (const l of shapes) {
    if (l.kind === 'circle') assert.equal(l.getElement().attrs.tabindex, '-1', l.opts.className);
    else assert.equal(l.opts.keyboard, false, 'the pin');
  }
});
