// Spec O1/O2: the map library and its tiles. The page's security policy gains one host (img-src), Leaflet loads only when Zones or History
// needs a map, and never on the check-in screen. Today is pinned like the other test files.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { loadLeaflet, LEAFLET_DIR } from '../js/map-loader.js';

const PIN = Date.parse('2026-12-16T05:00:00Z');
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// ---------- O2: the page's security policy ----------
const BEFORE = "default-src 'none'; script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/ https://cdn.jsdelivr.net/npm/tslib@2.8.1/+esm https://cdn.jsdelivr.net/npm/iceberg-js@0.8.1/+esm https://challenges.cloudflare.com/turnstile/v0/api.js; connect-src 'self' https://vthxvazuzshcetnjihxy.supabase.co; frame-src https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; object-src 'none'";
const AFTER = BEFORE.replace("img-src 'self' data:", "img-src 'self' data: https://tile.openstreetmap.org");
const metaCsp = () => read('index.html').match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)[1];
const headerCsp = () => read('_headers').match(/Content-Security-Policy: (.+)/)[1];

test('ML-01 the meta policy changes in exactly one place: img-src gains the OpenStreetMap tile host', () => {
  assert.equal(metaCsp(), AFTER);
});

test('ML-02 _headers carries the same policy (plus frame-ancestors none), so the host answers the same as the meta tag', () => {
  assert.equal(headerCsp(), `${AFTER}; frame-ancestors 'none'`);
});

test('ML-03 script-src and style-src still have no new source: the vendored files are covered by \'self\'', () => {
  for (const csp of [metaCsp(), headerCsp()]) {
    assert.match(csp, /script-src 'self' https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/ [^;]*turnstile\/v0\/api\.js;/);
    assert.match(csp, /style-src 'self';/);
    assert.equal((csp.match(/tile\.openstreetmap\.org/g) ?? []).length, 1);
  }
});

// ---------- O1: the loader ----------
class N {
  constructor(tag) { this.tag = tag; this.removed = false; }
  remove() { this.removed = true; }
}
let added, nodes;
beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: PIN });
  nodes = [];
  added = [];
  globalThis.document = {
    createElement: (t) => { const n = new N(t); nodes.push(n); return n; },
    head: { append: (...k) => added.push(...k) },
  };
  delete globalThis.L;
});
afterEach(() => mock.timers.reset());

// A fresh loader per test: its "already loaded" memory is module state.
const fresh = (() => { let i = 0; return () => import(`../js/map-loader.js?n=${i++}`); })();

test('ML-04 the loader adds leaflet.css and leaflet.js from the vendored folder once, and resolves with L when the script has run', async () => {
  const { loadLeaflet: load } = await fresh();
  const p = load();
  const [css, js] = added;
  assert.equal(css.tag, 'link');
  assert.equal(css.rel, 'stylesheet');
  assert.equal(css.href, `${LEAFLET_DIR}leaflet.css`);
  assert.equal(js.tag, 'script');
  assert.equal(js.src, `${LEAFLET_DIR}leaflet.js`);
  assert.equal(LEAFLET_DIR, './vendor/leaflet-1.9.4/');
  globalThis.L = { version: '1.9.4' };
  js.onload();
  assert.equal(await p, globalThis.L);
  assert.equal(load(), p, 'a second call is the same promise');
  await load();
  assert.equal(added.length, 2, 'no second pair of tags');
});

test('ML-05 a failed load removes its tags, rejects with map_unavailable, and the next call tries again', async () => {
  const { loadLeaflet: load } = await fresh();
  const p = load();
  const first = added.slice();
  first[1].onerror();
  await assert.rejects(p, /map_unavailable/);
  assert.ok(first.every((n) => n.removed), 'the broken tags are gone');
  const again = load();
  assert.equal(added.length, 4);
  globalThis.L = {};
  added[3].onload();
  await again;
});

test('ML-06 a script that ran but left no L is a failed load, not a silent one', async () => {
  const { loadLeaflet: load } = await fresh();
  const p = load();
  added[1].onload();
  await assert.rejects(p, /map_unavailable/);
});

// ---------- never on the check-in screen ----------
const imports = (file) => [...read(`js/${file}`).matchAll(/^import[^'"]*from '\.\/([\w-]+\.js)'/gm)].map((m) => m[1]);
const closure = (file, seen = new Set()) => {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const f of imports(file)) closure(f, seen);
  return seen;
};

test('ML-07 the check-in screen cannot reach the map code: nothing it imports, directly or not, loads Leaflet', () => {
  const reach = [...closure('checkin.js')];
  assert.deepEqual(reach.filter((f) => /^map/.test(f)), [], reach.join(', '));
});

test('ML-08 only the map module calls the loader, and only zones.js and history.js use the map module', () => {
  const files = readdirSync(new URL('../js/', import.meta.url)).filter((f) => f.endsWith('.js'));
  assert.deepEqual(files.filter((f) => /loadLeaflet\(/.test(read(`js/${f}`))).sort(), ['map-loader.js', 'map.js']);
  assert.deepEqual(files.filter((f) => imports(f).includes('map.js')).sort(), ['zones.js']); // history.js joins with the History map
  assert.deepEqual(files.filter((f) => imports(f).includes('map-loader.js')).sort(), ['map.js']);
});

test('ML-09 index.html has no Leaflet tag: the library is added by the loader, when a map is needed', () => {
  assert.doesNotMatch(read('index.html'), /leaflet/i);
});
