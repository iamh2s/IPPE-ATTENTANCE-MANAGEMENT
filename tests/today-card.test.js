// The Today card (js/today.js) driven in Node with a tiny fake page and a fake server.
// js/api.js (supabase-js from a CDN) is swapped for a stub by a loader hook; timers are Node's mock timers.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { indiaDate } from '../js/hours.js';

// Today is pinned to Wed 16 Dec 2026, 10:30 India time: the fixtures sit around that date, and no real date (a Sunday, the 1st, a year end) can change a result.
const PIN = Date.parse('2026-12-16T05:00:00Z');

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (s === './api.js' && c.parentURL.includes('/js/today.js')) {
        return { url: 'data:text/javascript,' + encodeURIComponent('export const state = globalThis.__t.state; export const rpc = (...a) => globalThis.__t.rpc(...a);'), shortCircuit: true };
      }
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'div') { this.tag = tag; this.kids = []; this.attrs = {}; this.dataset = {}; this.hidden = false; this.t = ''; this.fns = {}; this.after_ = []; }
  get textContent() { return this.t + this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); }
  set textContent(v) { this.t = String(v); this.kids = []; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.t = ''; this.kids = k; }
  after(n) { this.after_.push(n); }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  find(pred) { return pred(this) ? this : this.kids.map((k) => typeof k !== 'string' && k.find(pred)).find(Boolean) || null; }
}

let page, calls, T, gate, fail, people, att, chk, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const listeners = [];
const byId = (id) => [page['.dash'], ...page['.dash'].after_].map((r) => r.find((x) => x.attrs.id === id)).find(Boolean);

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: PIN });
  T = indiaDate();
  page = Object.fromEntries(['.dash', '#sec-dashboard', '#alert', '#status'].map((s) => [s, new N()]));
  page['#alert'].textContent = 'KEEP-ALERT';
  page['#status'].textContent = 'KEEP-STATUS';
  listeners.length = 0;
  globalThis.document = {
    visibilityState: 'visible',
    createElement: (t) => new N(t),
    querySelector: (s) => page[s] ?? byId(s.slice(1)) ?? null,
    addEventListener: (t, f) => t === 'visibilitychange' && listeners.push(f),
    fire: (v) => { document.visibilityState = v; listeners.forEach((f) => f()); },
  };
  people = [
    { id: 'h', full_name: 'Hari Boss', active: true, supervisor_id: null },
    { id: 'a', full_name: 'Asha Rao', active: true, supervisor_id: 'h' },
    { id: 'b', full_name: 'Bala K', active: true, supervisor_id: 'h' },
  ];
  att = [];
  chk = [{ employee_id: 'b', check_in: `${T}T03:30:00Z`, check_out: null, lunch_start: null, lunch_end: null, auto_out: false }];
  calls = [];
  gate = null;
  fail = null;
  const state = globalThis.__t?.state ?? {}; // the stub module is cached, so one state object lives for the whole file
  Object.assign(state, { me: { id: 'h', role: 'hr' }, profiles: people });
  globalThis.__t = {
    state,
    rpc: async (name) => {
      calls.push(name);
      const out = structuredClone(name === 'get_attendance' ? att : chk); // the answer as the server had it when asked
      if (gate) await gate;
      if (fail) throw Object.assign(new Error(name), { code: fail });
      return out;
    },
  };
});
afterEach(() => mock.timers.reset());

async function card() {
  const m = await import(`../js/today.js?n=${n++}`);
  m.init();
  m.show();
  await flush();
  return m;
}
const counts = () => byId('today-counts');

test('the card sits after the .dash grid, below the check-in card, not above the stats', async () => {
  await card();
  assert.equal(page['.dash'].after_.length, 1);
  assert.equal(page['.dash'].after_[0].attrs['aria-labelledby'], 'today-h');
});

test('counts use .key-list, names use .plain; only Not checked in starts open', async () => {
  await card();
  assert.equal(counts().attrs.class, 'key-list');
  const groups = byId('today-groups').kids;
  assert.deepEqual(groups.map((g) => g.tag), ['details', 'details']);
  assert.deepEqual(groups.map((g) => 'open' in g.attrs), [false, true]); // In, Not checked in
  assert.equal(groups[1].kids[1].attrs.class, 'plain');
  assert.match(groups[1].kids[0].textContent, /^Not checked in \(2\)$/);
});

test('css styles the Today card (a rule for .today-group exists)', () => {
  assert.match(readFileSync(new URL('../css/style.css', import.meta.url), 'utf8'), /\.today-group\b/);
});

test('a 60 s interval refreshes while the page is visible, 2 reads each time', async () => {
  await card();
  assert.deepEqual(calls, ['get_attendance', 'get_checkins']);
  mock.timers.tick(60000);
  await flush();
  assert.equal(calls.length, 4);
  mock.timers.tick(59999);
  await flush();
  assert.equal(calls.length, 4);
});

test('polling stops when the page is hidden, and resumes with one load when it is visible again', async () => {
  await card();
  document.fire('hidden');
  mock.timers.tick(180000);
  await flush();
  assert.equal(calls.length, 2);
  document.fire('visible');
  await flush();
  assert.equal(calls.length, 4);
  mock.timers.tick(60000);
  await flush();
  assert.equal(calls.length, 6);
});

test('a page coming back to view does not read while the dashboard is not shown', async () => {
  await card();
  page['#sec-dashboard'].hidden = true;
  document.fire('hidden');
  document.fire('visible');
  mock.timers.tick(60000);
  await flush();
  assert.equal(calls.length, 2);
});

test('an employee gets no card and no reads, also from refresh()', async () => {
  globalThis.__t.state.me = { id: 'a', role: 'employee' };
  const m = await card();
  await m.refresh();
  m.quiet();
  mock.timers.tick(120000);
  await flush();
  assert.equal(calls.length, 0);
  assert.equal(page['.dash'].after_[0].hidden, true);
});

test('refresh() reads attendance and check-ins once each', async () => {
  const m = await card();
  calls.length = 0;
  await m.refresh();
  assert.deepEqual(calls, ['get_attendance', 'get_checkins']);
});

test('background loads (timer, visibility, quiet) never touch #alert or #status, even on failure', async () => {
  const m = await card();
  fail = 'forbidden';
  mock.timers.tick(60000);
  await flush();
  document.fire('hidden');
  document.fire('visible');
  await flush();
  m.quiet();
  await flush();
  assert.equal(page['#alert'].textContent, 'KEEP-ALERT');
  assert.equal(page['#status'].textContent, 'KEEP-STATUS');
  assert.equal(byId('today-note').textContent !== '', true, 'the note inside the card says it failed');
  assert.match(counts().textContent, /Not checked in/, 'the last data stays');
  assert.equal(page['.dash'].after_[0].getAttribute('aria-busy'), null);
  fail = null;
  mock.timers.tick(60000);
  await flush();
  assert.equal(byId('today-note').textContent, '', 'the note clears on success');
});

test('the Refresh path reports a failure in #alert', async () => {
  const m = await card();
  fail = 'forbidden';
  await m.refresh();
  assert.notEqual(page['#alert'].textContent, 'KEEP-ALERT');
});

test('an overlapping background load is dropped while the card is busy, and the first answer is kept', async () => {
  const m = await card();
  calls.length = 0;
  let open;
  gate = new Promise((r) => (open = r));
  const first = m.refresh();
  await flush();
  assert.equal(page['.dash'].after_[0].getAttribute('aria-busy'), 'true');
  m.quiet();
  mock.timers.tick(60000);
  m.quiet();
  await flush();
  assert.equal(calls.length, 2);
  chk = [];
  gate = null;
  open();
  await first;
  await flush();
  assert.equal(page['.dash'].after_[0].getAttribute('aria-busy'), null);
  assert.match(counts().textContent, /2\s*Not checked in/, 'the first answer was rendered, not thrown away');
});

test('#today-counts is replaced only when its text changes', async () => {
  await card();
  const before = counts().kids[0];
  mock.timers.tick(60000);
  await flush();
  assert.equal(counts().kids[0], before, 'same data, same nodes');
  chk = [];
  mock.timers.tick(60000);
  await flush();
  assert.notEqual(counts().kids[0], before);
  assert.match(counts().textContent, /3\s*Not checked in/);
});

test('Refresh while a load is running waits for it and then reads again (it is not dropped)', async () => {
  const m = await card();
  calls.length = 0;
  let open;
  gate = new Promise((r) => (open = r));
  const first = m.quiet();
  await flush();
  const again = m.refresh(); // the button, pressed during the background read
  await flush();
  assert.equal(calls.length, 2, 'still only the first read: the second waits');
  chk = [];
  gate = null;
  open();
  await first;
  await again;
  assert.equal(calls.length, 4, 'the second read ran after the first');
  assert.match(counts().textContent, /3\s*Not checked in/, 'and its newer answer is on screen');
  assert.equal(page['.dash'].after_[0].getAttribute('aria-busy'), null);
});
