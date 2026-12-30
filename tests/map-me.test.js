// Spec Q3: the check-in screen reuses History's read-only map (pinsMap in js/map.js) and adds a dot for "you are here" and fitAll().
// Leaflet is a stand-in (tests/map-fake.js). The map takes no clicks: nobody can place or move anything on it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import { makeL } from './map-fake.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/map.js') && s === './map-loader.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const loadLeaflet = async () => globalThis.__L;'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N { constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.textContent = ''; } append(...k) { this.kids.push(...k); } setAttribute(k, v) { this.attrs[k] = String(v); } }
let L;
beforeEach(() => {
  L = makeL();
  globalThis.__L = L;
  globalThis.document = { createElement: (t) => new N(t) };
});
const { pinsMap } = await import('../js/map.js');
const ZONES = [{ name: 'Head office', lat: 12.9716, lng: 77.5946, radius_m: 150, active: true }, { name: '<b>Site B</b>', lat: 13.05, lng: 80.2, radius_m: 300, active: true }];

test('MM-01 zones are drawn as circles with their names as text, and the map takes no clicks (nobody can place or move anything)', async () => {
  const map = await pinsMap({});
  map.zones(ZONES);
  const m = L.maps[0];
  const rings = m.all().filter((l) => l.kind === 'circle');
  assert.deepEqual(rings.map((r) => [r.ll.lat, r.ll.lng, r.opts.radius]), [[12.9716, 77.5946, 150], [13.05, 80.2, 300]]);
  assert.equal(rings[1].tip.content.kids[0], '<b>Site B</b>');
  assert.deepEqual(Object.keys(m.h), [], 'no click, no drag listener on the map');
  assert.equal(m.all().filter((l) => l.kind === 'marker').length, 0, 'no draggable pin');
});

test('MM-02 "you are here" is a dot with its words as text, out of the Tab order; a dot is not a Leaflet marker with a picture', async () => {
  const map = await pinsMap({});
  map.pins([{ key: 'me', lat: 12.97, lng: 77.59, label: 'You are here (±13 m)', dot: true }]);
  const dot = L.maps[0].all().find((l) => l.kind === 'dot');
  assert.ok(dot, 'a circle marker');
  assert.equal(dot.opts.className, 'me-dot');
  assert.deepEqual([dot.ll.lat, dot.ll.lng], [12.97, 77.59]);
  assert.equal(dot.el.attrs.tabindex, '-1');
  assert.equal(dot.tip.content.kids[0], 'You are here (±13 m)');
  assert.equal(L.maps[0].all().filter((l) => l.kind === 'marker').length, 0);
});

test('MM-03 pins without dot:true are the History markers as before', async () => {
  const map = await pinsMap({});
  map.pins([{ key: 'a', lat: 1, lng: 2, label: 'Eve' }]);
  assert.equal(L.maps[0].all().filter((l) => l.kind === 'marker').length, 1);
  assert.equal(L.maps[0].all().filter((l) => l.kind === 'dot').length, 0);
});

test('MM-04 a new reading replaces the dot (one dot, not a trail); no position removes it', async () => {
  const map = await pinsMap({});
  map.pins([{ key: 'me', lat: 1, lng: 2, label: 'x', dot: true }]);
  map.pins([{ key: 'me', lat: 3, lng: 4, label: 'x', dot: true }]);
  assert.deepEqual(L.maps[0].all().filter((l) => l.kind === 'dot').map((d) => [d.ll.lat, d.ll.lng]), [[3, 4]]);
  map.pins([]);
  assert.equal(L.maps[0].all().filter((l) => l.kind === 'dot').length, 0);
});

test('MM-05 fitAll opens the view on the zones and the dot together, and does nothing when there is nothing to fit', async () => {
  const map = await pinsMap({});
  map.fitAll();
  assert.equal(L.maps[0].calls.filter((c) => c[0] === 'fitBounds').length, 0);
  map.zones(ZONES);
  map.pins([{ key: 'me', lat: 12.97, lng: 77.59, label: 'x', dot: true }]);
  const before = L.maps[0].calls.filter((c) => c[0] === 'fitBounds').length;
  map.fitAll();
  const fits = L.maps[0].calls.filter((c) => c[0] === 'fitBounds');
  assert.equal(fits.length, before + 1);
  assert.equal(fits.at(-1)[1].count, 3, 'two zones and the dot');
  assert.equal(fits.at(-1)[2].maxZoom, 16, 'never closer than street level');
});

test('MM-06 History keeps its way: pins() fits the view to the pins unless told not to; fitAll fits once, without animation, over every zone and the dot', async () => {
  const map = await pinsMap({});
  const fits = () => L.maps[0].calls.filter((c) => c[0] === 'fitBounds');
  map.zones(ZONES);
  map.pins([{ key: 'a', lat: 1, lng: 2, label: 'Eve' }]);
  assert.equal(fits().length, 1, 'History: pins() still fits to the pins');
  map.pins([{ key: 'me', lat: 12.97, lng: 77.59, label: 'x', dot: true }], false);
  assert.equal(fits().length, 1, 'pins(list, false) leaves the view alone');
  map.fitAll();
  assert.equal(fits().length, 2);
  assert.equal(fits().at(-1)[1].count, 3, 'both zones and the dot');
  assert.equal(fits().at(-1)[2].animate, false, 'a fit that is not swallowed by a zoom still running');
});

test('MM-07 zone names can be always on (a permanent tooltip) on the check-in map, and stay hover-only for HR\'s maps', async () => {
  const map = await pinsMap({});
  map.zones(ZONES, true);
  assert.deepEqual(L.maps[0].all().filter((l) => l.kind === 'circle').map((l) => l.tip.opts?.permanent), [true, true]);
  map.zones(ZONES);
  assert.deepEqual(L.maps[0].all().filter((l) => l.kind === 'circle').map((l) => l.tip.opts?.permanent), [undefined, undefined]);
});

test('MM-08 the dot sits in its own pane, made before it is drawn, so it is always above the names (the pane\'s z-index is in the css, above Leaflet\'s tooltip pane at 650)', async () => {
  const map = await pinsMap({});
  assert.deepEqual(L.maps[0].panes, ['me']);
  map.zones(ZONES, true);
  map.pins([{ key: 'me', lat: 12.97, lng: 77.59, label: 'x', dot: true }], false);
  assert.equal(L.maps[0].all().find((l) => l.kind === 'dot').opts.pane, 'me');
  const css = fs.readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  // leaflet.css loads later (with the first map) and has `.leaflet-pane { z-index: 400 }`: at equal specificity it would win, so our rule needs two classes.
  const rule = css.match(/([^{}]*\.leaflet-me-pane)\s*\{[^}]*z-index:\s*(\d+)/);
  assert.ok(rule, 'a rule for the me pane');
  assert.ok((rule[1].match(/\.[\w-]+/g) ?? []).length >= 2, `selector "${rule[1].trim()}" must have two classes to beat .leaflet-pane`);
  const z = Number(rule[2]);
  assert.ok(z > 650, `z-index ${z} must be above the tooltip pane (650)`);
});

test('MM-09 the always-on names sit above the circle\'s centre, so the dot does not cover them (the check-in map only)', async () => {
  const map = await pinsMap({});
  map.zones(ZONES, true);
  assert.deepEqual(L.maps[0].all().filter((l) => l.kind === 'circle').map((l) => l.tip.opts.direction), ['top', 'top']);
});
