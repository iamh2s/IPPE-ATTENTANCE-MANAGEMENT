// Spec O8: the History map. HR and supervisors see a pin for each check-in in view that has a saved position, with the zones for context,
// and a "Show on map" button on each such row. Leaflet is a stand-in (tests/map-fake.js). Today is pinned like the other test files.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { makeL } from './map-fake.js';
import { today, addDays } from '../js/dom.js';

const PIN = Date.parse('2026-12-16T05:00:00Z');
mock.timers.enable({ apis: ['Date'], now: PIN }); // for this whole file, before T is read
const T = today();

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/history.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__mh.rpc(...a); export const state = globalThis.__mh.state;'), shortCircuit: true };
      if (c.parentURL.includes('/js/map.js') && s === './map-loader.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const loadLeaflet = () => globalThis.__mh.load();'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.fns = {}; this.textContent = ''; this.value = ''; this.dataset = {}; this.hidden = false; this.disabled = false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  click() { (this.fns.click ?? []).forEach((f) => f()); }
  fire(t) { (this.fns[t] ?? []).forEach((f) => f({ preventDefault() {} })); }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  remove() {}
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
}
const textOf = (n) => (typeof n === 'string' ? n : (n.textContent ?? '') + (n.kids ?? []).map(textOf).join(' '));
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

const CODES = [{ code: 'P', label: 'Present', present_value: 1 }];
const person = (id, name, code) => ({ id, full_name: name, emp_code: code, department: 'Site', worker_type: 'staff', role: 'employee', supervisor_name: 'Sam S', doj: addDays(T, -400), date_of_leaving: null, phone: null });
const EVE = person('e1', 'Eve One', 'E1');
const RAJ = person('e2', '<b>Raj Two</b>', 'R2');
const day = (id, d, o = {}) => ({ employee_id: id, att_date: d, status: 'P', note: null, auto: false, marked_by_name: 'Hana HR', check_in: `${d}T03:30:00Z`, check_out: `${d}T11:30:00Z`, ...o });
const POS = { in_lat: 12.9716, in_lng: 77.5946, in_accuracy_m: 12.3 };
const STATE = { me: { id: 'hr1', role: 'hr' }, profiles: [], codes: CODES, codeOf: new Map(CODES.map((c) => [c.code, c])), byId: new Map(), holidays: new Set(), departments: [] };
const ZONES = [{ id: 1, name: 'Head office', lat: 12.9716, lng: 77.5946, radius_m: 150, active: true }];

let page, L, loads, days, zonesFail, n = 0;
beforeEach(() => {
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  page['#hist-range'].value = 'month';
  globalThis.document = { activeElement: null, body: new N(), querySelector: (s) => page[s], createElement: (t) => new N(t) };
  L = makeL();
  loads = 0;
  zonesFail = false;
  STATE.me = { id: 'hr1', role: 'hr' };
  STATE.profiles = [EVE, RAJ];
  STATE.byId = new Map(STATE.profiles.map((p) => [p.id, p]));
  days = [day('e1', addDays(T, -1), POS), day('e1', addDays(T, -2)), day('e2', addDays(T, -3), { ...POS, in_lat: 13.05, in_lng: 80.2, in_accuracy_m: null })];
  globalThis.__mh = {
    state: STATE,
    load: async () => { loads++; return L; },
    rpc: async (name, args) => {
      if (name === 'get_zones') { if (zonesFail) throw new Error('forbidden'); return structuredClone(ZONES); }
      if (name === 'get_leave_balance') return [];
      const mine = (id) => !args.p_person || args.p_person === id;
      return structuredClone({ people: STATE.profiles.filter((p) => mine(p.id)), days: days.filter((d) => mine(d.employee_id) && d.att_date >= args.p_from && d.att_date <= args.p_to) });
    },
  };
});
afterEach(() => {});

const open = async () => {
  const m = await import(`../js/history.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
};
const markers = () => L.maps[0]?.all().filter((l) => l.kind === 'marker') ?? [];
const buttons = () => page['#hist-table tbody'].all().filter((b) => b.tag === 'button');
const links = () => page['#hist-table tbody'].all().filter((a) => a.tag === 'a');

test('MH-01 HR sees a pin for each check-in in view that has a saved position, labelled with name, date, time and ±N m; the zones are drawn for context', async () => {
  await open();
  assert.equal(loads, 1);
  assert.equal(page['#hist-map'].hidden, false);
  assert.equal(markers().length, 2, 'the day without a position has no pin');
  const labels = markers().map((m) => textOf(m.tip.content)).sort();
  assert.deepEqual(labels, [`<b>Raj Two</b>, ${fmtD(addDays(T, -3))}, 9:00 AM`, `Eve One, ${fmtD(addDays(T, -1))}, 9:00 AM, ±13 m`]);
  const rings = L.maps[0].all().filter((l) => l.kind === 'circle');
  assert.deepEqual(rings.map((r) => [textOf(r.tip.content), r.opts.radius]), [['Head office', 150]]);
});
const fmtD = (d) => { const [y, m, dd] = d.split('-'); return `${Number(dd)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y}`; };

test('MH-02 labels are nodes, never strings, so a name with markup stays text in the tooltip and the popup', async () => {
  await open();
  for (const m of markers()) {
    assert.equal(typeof m.tip.content, 'object');
    assert.equal(typeof m.popup.content, 'object');
    assert.notEqual(m.tip.content, m.popup.content, 'one node cannot sit in two overlays');
  }
});

test('MH-03 with no saved position in view the map box stays hidden and Leaflet is never loaded', async () => {
  days = [day('e1', addDays(T, -1)), day('e2', addDays(T, -2))];
  await open();
  assert.equal(loads, 0);
  assert.equal(page['#hist-map'].hidden, true);
  assert.deepEqual(buttons().filter((b) => b.kids.includes('Show on map')), []);
});

test('MH-04 an employee never gets the map or the buttons, even if a row carried a position', async () => {
  STATE.me = { id: 'e1', role: 'employee' };
  STATE.profiles = [EVE];
  STATE.byId = new Map([['e1', EVE]]);
  await open();
  assert.equal(loads, 0);
  assert.equal(page['#hist-map'].hidden, true);
  assert.equal(buttons().filter((b) => b.kids.includes('Show on map')).length, 0);
});

test('MH-05 a supervisor gets the map and the buttons', async () => {
  STATE.me = { id: 's1', role: 'supervisor' };
  await open();
  assert.equal(loads, 1);
  assert.equal(markers().length, 2);
  assert.equal(buttons().filter((b) => b.kids.includes('Show on map')).length, 2);
});

test('MH-06 each row with a position has "Show on map" beside "View on Google Maps", named for the person and the day; rows without one have neither', async () => {
  await open();
  const show = buttons().filter((b) => b.kids.includes('Show on map'));
  assert.equal(show.length, 2);
  assert.equal(links().length, 2);
  assert.deepEqual(show.map((b) => b.attrs['aria-label']).sort(), [`Show <b>Raj Two</b>, ${fmtD(addDays(T, -3))} on the map`, `Show Eve One, ${fmtD(addDays(T, -1))} on the map`]);
  assert.equal(show[0].attrs.type, 'button');
  // beside the link: the same cell
  const cell = page['#hist-table tbody'].kids.find((tr) => tr.all().includes(show[0])).all().find((c) => c.tag === 'td' && c.all().includes(show[0]));
  assert.ok(cell.all().some((x) => x.tag === 'a'), 'the Google Maps link is in the same cell');
});

test('MH-07 "Show on map" moves to that pin, opens its label, and says what is shown', async () => {
  await open();
  const eve = buttons().find((b) => b.attrs['aria-label']?.startsWith('Show Eve One'));
  eve.click();
  await flush();
  const pin = markers().find((m) => textOf(m.tip.content).startsWith('Eve One'));
  assert.equal(pin.opened, true, 'its popup is open');
  const m = L.maps[0];
  assert.deepEqual(m.view.ll, { lat: 12.9716, lng: 77.5946 });
  assert.ok(m.view.zoom >= 16);
  assert.match(page['#status'].textContent, /^Showing Eve One, \d+ \w+ \d{4} on the map\.$/);
});

test('MH-08 typing in the search box redraws the pins from the rows still shown', async () => {
  await open();
  page['#hist-q'].value = 'eve';
  page['#hist-q'].fire('input');
  await flush();
  assert.deepEqual(markers().map((m) => textOf(m.tip.content).split(',')[0]), ['Eve One']);
  assert.equal(L.maps.length, 1, 'the same map');
});

test('MH-09 if the zones cannot be read the pins still show; if the map cannot be loaded the rows and their Google Maps links still show and the button says so', async () => {
  zonesFail = true;
  await open();
  assert.equal(markers().length, 2);
  assert.equal(L.maps[0].all().filter((l) => l.kind === 'circle').length, 0);
  zonesFail = false;
  globalThis.__mh.load = async () => { throw new Error('map_unavailable'); };
  L = makeL();
  await open();
  assert.equal(page['#hist-map'].hidden, true);
  assert.equal(links().length, 2, 'the Google Maps links are the fallback');
  buttons().find((b) => b.kids.includes('Show on map')).click();
  await flush();
  assert.match(page['#alert'].textContent, /map could not be loaded.*View on Google Maps/i);
});

test('MH-10 the page has the History map box, labelled, and it is left out of print', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="hist-map" class="map tall" role="region" aria-label="Map of check-in positions[^"]*" hidden><\/div>/);
  assert.match(html, /<p id="hist-map-note" class="note" role="status"><\/p>/);
});

test('MH-11 no shape on the History map is a Tab stop without a name: zone circles are out of the Tab order and pins have keyboard off (the Show on map buttons in the rows are the keyboard path)', async () => {
  await open();
  const shapes = L.maps[0].all().filter((l) => l.kind !== 'tile');
  assert.ok(shapes.some((l) => l.kind === 'circle') && shapes.some((l) => l.kind === 'marker'));
  for (const l of shapes) {
    if (l.kind === 'circle') assert.equal(l.getElement().attrs.tabindex, '-1');
    else assert.equal(l.opts.keyboard, false);
  }
});
