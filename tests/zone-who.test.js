// Spec R1: "Who is this zone for?" on the Zones screen (js/zones.js, js/zone-people.js, index.html). Fake page, fake server.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/zones.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__zw.rpc(...a); export const state = globalThis.__zw.state;'), shortCircuit: true };
      if (c.parentURL.includes('/js/map.js') && s === './map-loader.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const loadLeaflet = () => Promise.reject(new Error("map_unavailable"));'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.value = ''; this.checked = false; this.hidden = false; this.dataset = {}; this.fns = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  fire(t, ev = {}) { for (const f of this.fns[t] ?? []) f({ preventDefault() {}, target: this, ...ev }); }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  reset() {}
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
}
const textOf = (n) => (typeof n === 'string' ? n : (n.textContent ?? '') + (n.kids ?? []).map(textOf).join(''));
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

const P = (id, name, o = {}) => ({ id, full_name: name, emp_code: id.toUpperCase(), department: 'Ops', role: 'employee', supervisor_id: null, active: true, ...o });
const PEOPLE = [P('h1', 'Hana HR', { role: 'hr' }), P('s1', 'Sam Sup', { role: 'supervisor' }), P('s2', 'Sia Sup', { role: 'supervisor' }),
  P('e1', 'Eve One', { supervisor_id: 's1', department: 'Site' }), P('e2', 'Raj Two', { supervisor_id: 's1' }), P('e3', 'Zed Three', { supervisor_id: 's2' }), P('e4', 'Old Hand', { supervisor_id: 's1', active: false })];
const Z = (o) => ({ id: 1, name: 'Gate', lat: 12.97, lng: 77.59, radius_m: 150, scope: 'everyone', kind: 'hr', active: true, created_by: 'h1', created_by_name: 'Hana HR', can_edit: true, ...o });

const state = {}; // one object for the whole file: the stubbed api.js module is made once
let page, calls, zones;
beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-16T05:00:00Z') });
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  calls = [];
  zones = [Z()];
  Object.assign(state, { me: { id: 'h1', role: 'hr' }, profiles: PEOPLE, byId: new Map(PEOPLE.map((p) => [p.id, p])) });
  globalThis.__zw = { state, rpc: async (name, args) => { calls.push([name, args]); return name === 'get_zones' ? structuredClone(zones) : {}; } };
  page['#zone-radius'].value = '150';
  page['#zone-active'].checked = true;
  page['#zone-for-all'].checked = true;
  page['#zone-map'].hidden = true;
});
afterEach(() => mock.timers.reset());

let n = 0;
async function screen(me, list) {
  if (me) state.me = me;
  if (list) zones = list;
  const m = await import(`../js/zones.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
  return m;
}
const fill = () => { page['#zone-name'].value = 'Dock'; page['#zone-lat'].value = '12.9'; page['#zone-lng'].value = '77.5'; };
const save = async () => { page['#zone-form'].fire('submit'); await flush(); };
const boxes = () => page['#zone-people-list'].kids.map((l) => ({ label: textOf(l), box: l.all().find((x) => x.tag === 'input') }));
const upserts = () => calls.filter(([n]) => n === 'upsert_zone').map(([, a]) => a.p);
const pickWho = (which) => { page['#zone-for-all'].checked = which === 'all'; page['#zone-for-people'].checked = which === 'people'; page[`#zone-for-${which}`].fire('change'); };
const tick = (id) => { const b = boxes().find((x) => x.box.value === id).box; b.checked = !b.checked; b.fire('change'); };

test('ZW-01 HR: a new zone is for Everyone unless "Chosen people" is picked; the list shows only then, with every active person', async () => {
  await screen();
  assert.equal(page['#zone-for-all-t'].textContent, 'Everyone');
  assert.equal(page['#zone-people'].hidden, true);
  pickWho('people');
  assert.equal(page['#zone-people'].hidden, false);
  assert.deepEqual(boxes().map((b) => b.label.split(' ')[0] + ' ' + b.label.split(' ')[1]), ['Eve One', 'Hana HR', 'Raj Two', 'Sam Sup', 'Sia Sup', 'Zed Three'], 'by name, no deactivated person');
  assert.match(boxes()[0].label, /E1/);
  assert.match(boxes()[0].label, /Site/);
});

test('ZW-02 HR saves Everyone with scope everyone and no people', async () => {
  await screen();
  fill();
  await save();
  assert.deepEqual(upserts(), [{ name: 'Dock', lat: 12.9, lng: 77.5, radius_m: 150, active: true, scope: 'everyone' }]);
});

test('ZW-03 HR saves chosen people (a supervisor and an HR too) with scope people and their ids', async () => {
  await screen();
  fill();
  pickWho('people');
  tick('s1');
  tick('e1');
  tick('h1');
  await save();
  const p = upserts()[0];
  assert.equal(p.scope, 'people');
  assert.deepEqual([...p.people].sort(), ['e1', 'h1', 's1']);
});

test('ZW-04 chosen people with nobody ticked is refused in words, nothing is sent, and focus goes to the list', async () => {
  await screen();
  fill();
  pickWho('people');
  await save();
  assert.deepEqual(upserts(), []);
  assert.match(page['#alert'].textContent, /at least one person/i);
  assert.equal(document.activeElement, page['#zone-people-q']);
});

test('ZW-05 the search narrows the list by name, code or department and keeps the ticks of people it hides; the count says both', async () => {
  await screen();
  fill();
  pickWho('people');
  tick('e1');
  page['#zone-people-q'].value = 'raj';
  page['#zone-people-q'].fire('input');
  assert.deepEqual(boxes().map((b) => b.box.value), ['e2']);
  tick('e2');
  page['#zone-people-q'].value = 's1';
  page['#zone-people-q'].fire('input');
  assert.deepEqual(boxes().map((b) => b.box.value), ['s1']);
  page['#zone-people-q'].value = 'nobody here';
  page['#zone-people-q'].fire('input');
  assert.match(page['#zone-people-count'].textContent, /^2 chosen\. No one matches\./);
  page['#zone-people-q'].value = '';
  page['#zone-people-q'].fire('input');
  assert.equal(boxes().length, 6);
  assert.equal(boxes().find((b) => b.box.value === 'e1').box.checked, true, 'a tick survives a search');
  await save();
  assert.deepEqual([...upserts()[0].people].sort(), ['e1', 'e2']);
});

test('ZW-06 a supervisor: "My whole team" or chosen people from their own team only; scope team by default', async () => {
  await screen({ id: 's1', role: 'supervisor' }, [Z({ id: 2, kind: 'team', scope: 'team', created_by: 's1' })]);
  assert.equal(page['#zone-for-all-t'].textContent, 'My whole team');
  pickWho('people');
  assert.deepEqual(boxes().map((b) => b.box.value), ['e1', 'e2'], 'not Zed (another team), not Old Hand (deactivated), not themselves');
  pickWho('all');
  fill();
  await save();
  assert.equal(upserts()[0].scope, 'team');
  assert.equal('people' in upserts()[0], false);
  pickWho('people');
  tick('e2');
  fill();
  await save();
  assert.deepEqual(upserts()[1], { name: 'Dock', lat: 12.9, lng: 77.5, radius_m: 150, active: true, scope: 'people', people: ['e2'] });
});

test('ZW-07 editing a people zone shows its people ticked, and saving can switch it back to everyone (no people sent)', async () => {
  const m = await screen(null, [Z({ scope: 'people', people: ['e1', 'h1'] })]);
  page['#zone-table tbody'].all().find((x) => x.tag === 'button' && x.attrs['aria-label'] === 'Edit Gate').fns.click[0]();
  assert.equal(page['#zone-for-people'].checked, true);
  assert.equal(page['#zone-people'].hidden, false);
  assert.deepEqual(boxes().filter((b) => b.box.checked).map((b) => b.box.value).sort(), ['e1', 'h1']);
  pickWho('all');
  await save();
  assert.deepEqual(upserts()[0], { name: 'Gate', lat: 12.97, lng: 77.59, radius_m: 150, active: true, id: 1, scope: 'everyone' });
  assert.ok(m);
});

test('ZW-08 HR editing a supervisor\'s zone: "Whole team" or chosen people from that supervisor\'s team, whoever HR is', async () => {
  await screen(null, [Z({ id: 5, kind: 'team', scope: 'team', created_by: 's2', created_by_name: 'Sia Sup' })]);
  page['#zone-table tbody'].all().find((x) => x.tag === 'button' && x.attrs['aria-label'] === 'Edit Gate').fns.click[0]();
  assert.equal(page['#zone-for-all-t'].textContent, 'Whole team');
  assert.equal(page['#zone-for-all'].checked, true);
  pickWho('people');
  assert.deepEqual(boxes().map((b) => b.box.value), ['e3'], 'the team of the supervisor who made it');
  tick('e3');
  await save();
  assert.deepEqual(upserts()[0], { name: 'Gate', lat: 12.97, lng: 77.59, radius_m: 150, active: true, id: 5, scope: 'people', people: ['e3'] });
});

test('ZW-09 Clear and a saved zone put the form back: Everyone, nobody ticked, no search text', async () => {
  await screen();
  fill();
  pickWho('people');
  tick('e1');
  page['#zone-people-q'].value = 'eve';
  await save();
  assert.equal(page['#zone-for-all'].checked, true);
  assert.equal(page['#zone-people'].hidden, true);
  assert.equal(page['#zone-people-q'].value, '');
  pickWho('people');
  assert.equal(boxes().filter((b) => b.box.checked).length, 0);
});

test('ZW-10 the list says who each zone is for', async () => {
  await screen(null, [Z(), Z({ id: 2, name: 'Yard', kind: 'team', scope: 'team', created_by: 's1' }), Z({ id: 3, name: 'Dock', scope: 'people', people: ['e1', 'e2', 'h1'] }), Z({ id: 4, name: 'Far', scope: 'people', people: ['e1', 'e2', 'h1', 's1'] }), Z({ id: 6, name: 'Locked', scope: 'people', can_edit: false })]);
  const col = page['#zone-table tbody'].kids.map((tr) => tr.kids[2] && textOf(tr.kids[2]));
  assert.deepEqual(col, ['Everyone', 'Whole team', '3 people: Eve One, Raj Two, Hana HR', '4 people: Eve One, Raj Two, Hana HR…', 'Chosen people']);
});

test('ZW-11 index.html: a fieldset with a legend, two radios, a labelled search, a status count and a labelled group of boxes', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const who = html.match(/<fieldset id="zone-who"[\s\S]*?<\/fieldset>/)?.[0] ?? '';
  assert.match(who, /<legend>Who is this zone for\?<\/legend>/);
  assert.match(who, /<input id="zone-for-all" type="radio" name="zone-for" value="all" checked>/);
  assert.match(who, /<input id="zone-for-people" type="radio" name="zone-for" value="people">/);
  assert.match(who, /<span id="zone-for-all-t">Everyone<\/span>/);
  assert.match(who, /<label class="field"><span>Search people \(name, code or department\)<\/span><input id="zone-people-q" type="search"/);
  assert.match(who, /<p id="zone-people-count" class="note" role="status"><\/p>/);
  assert.match(who, /<div id="zone-people-list" class="who-list" role="group" aria-label="People this zone is for"><\/div>/);
  assert.match(who, /<div id="zone-people" hidden>/);
});
