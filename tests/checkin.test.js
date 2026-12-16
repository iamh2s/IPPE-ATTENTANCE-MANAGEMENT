// The dashboard check-in card (js/checkin.js), driven in Node with a tiny fake page and a fake server.
// js/api.js (supabase-js from a CDN) is swapped for a stub by a loader hook; timers are Node's mock timers.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { indiaDate, RULES } from '../js/hours.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (s === './api.js' && c.parentURL.includes('/js/checkin.js')) {
        return { url: 'data:text/javascript,' + encodeURIComponent('export const state = globalThis.__ci.state; export const rpc = (...a) => globalThis.__ci.rpc(...a);'), shortCircuit: true };
      }
      return next(s, c);
    }`),
);

class Node_ {
  constructor(id) { this.id = id; this.textContent = ''; this.hidden = false; this.dataset = {}; this.attrs = {}; this.fns = []; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { if (t === 'click') this.fns.push(f); }
  click() { this.fns.forEach((f) => f()); }
  focus() { document.activeElement = this; }
}

let page, calls, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const T = indiaDate();
const row = (o = {}) => ({ employee_id: 'u1', att_date: T, check_in: `${T}T03:30:00Z`, lunch_start: null, lunch_end: null, check_out: null, auto_out: false, ...o });

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  page = Object.fromEntries(['#ci-card', '#ci-a', '#ci-b', '#ci-text', '#ci-note', '#ci-loc', '#h-ci', '#alert', '#status'].map((id) => [id, new Node_(id)]));
  const listeners = [];
  globalThis.document = { visibilityState: 'visible', activeElement: null, querySelector: (s) => page[s], addEventListener: (t, f) => t === 'visibilitychange' && listeners.push(f), fire: () => listeners.forEach((f) => f()) };
  calls = [];
  server = { rows: [], reply: {}, fail: null };
  globalThis.__ci = {
    state: { me: { id: 'u1' } },
    rpc: async (name, args) => {
      calls.push(name);
      if (name === 'get_checkins') return structuredClone(server.rows);
      if (server.fail?.[name]) throw Object.assign(new Error(name), { code: server.fail[name] });
      return structuredClone(server.reply[name]);
    },
  };
});
afterEach(() => mock.timers.reset());

// a fresh copy of the module (its state is per module), started and shown
async function card({ rows = [], onChange } = {}) {
  server.rows = rows;
  const m = await import(`../js/checkin.js?n=${n++}`);
  m.init(onChange);
  await m.show();
  await flush();
  return m;
}

test('K-01 a second tap just after "Check in" does not start lunch; after 1.5 s the button works', async () => {
  await card();
  server.reply.check_in = row();
  server.reply.start_lunch = row({ lunch_start: `${T}T07:00:00Z` });
  page['#ci-a'].click();
  await flush();
  assert.equal(page['#ci-a'].textContent, 'Start lunch', 'the button changed in place');
  assert.equal(page['#ci-a'].getAttribute('aria-disabled'), 'true');
  page['#ci-a'].click();
  await flush();
  assert.ok(!calls.includes('start_lunch'), 'the second tap did nothing');
  mock.timers.tick(1500);
  assert.equal(page['#ci-a'].getAttribute('aria-disabled'), null);
  page['#ci-a'].click();
  await flush();
  assert.ok(calls.includes('start_lunch'));
});

test('K-02 a second tap just after "End lunch" does not check out', async () => {
  await card({ rows: [row({ lunch_start: `${T}T07:00:00Z` })] });
  assert.equal(page['#ci-a'].textContent, 'End lunch');
  server.reply.end_lunch = row({ lunch_start: `${T}T07:00:00Z`, lunch_end: `${T}T08:00:00Z` });
  server.reply.check_out = row({ check_out: `${T}T12:30:00Z` });
  page['#ci-a'].click();
  await flush();
  assert.equal(page['#ci-a'].textContent, 'Check out');
  page['#ci-a'].click();
  await flush();
  assert.ok(!calls.includes('check_out'));
  assert.equal(page['#ci-a'].getAttribute('aria-disabled'), 'true');
});

test('K-03 the lock survives a render in between (a ping) and ends by itself', async () => {
  const m = await card();
  server.reply.check_in = row();
  page['#ci-a'].click();
  await flush();
  server.rows = [row()];
  document.fire(); // coming back to the page re-reads the card and renders again
  await flush();
  assert.equal(page['#ci-b'].getAttribute('aria-disabled'), 'true');
  mock.timers.tick(1500);
  assert.equal(page['#ci-b'].getAttribute('aria-disabled'), null);
  assert.ok(m);
});

test('K-04 a successful action tells the dashboard (onChange); a failed one does not', async () => {
  let changed = 0;
  // like the dashboard's re-read, onChange clears the message line when it starts: the result must still be said afterwards
  await card({ onChange: () => { changed++; page['#status'].textContent = ''; } });
  server.fail = { check_in: 'already_checked_in' };
  page['#ci-a'].click();
  await flush();
  assert.equal(changed, 0);
  server.fail = null;
  server.reply.check_in = row();
  mock.timers.tick(1500);
  page['#ci-a'].click();
  await flush();
  assert.equal(changed, 1);
  assert.match(page['#status'].textContent, /^Checked in at /, 'the result is said after onChange cleared the line');
});

test('K-05 after a refused action the card re-reads today and keeps the alert', async () => {
  await card();
  server.rows = [row({ lunch_start: `${T}T07:00:00Z` })]; // done on another device
  server.fail = { check_in: 'already_checked_in' };
  page['#ci-a'].click();
  await flush();
  assert.ok(page['#alert'].textContent.length > 0, 'the refusal is shown');
  assert.equal(page['#ci-a'].textContent, 'End lunch', 'the card caught up with the server');
});

test('K-06 coming back to the page picks up a check-in made elsewhere, without touching the alert or status', async () => {
  await card();
  page['#alert'].textContent = 'kept';
  server.rows = [row()];
  document.fire();
  await flush();
  assert.equal(page['#ci-a'].textContent, 'Start lunch');
  assert.equal(page['#alert'].textContent, 'kept');
});

test('K-07 when the pressed button hides (check out), focus goes to the card heading', async () => {
  await card({ rows: [row()] });
  server.reply.check_out = row({ check_out: `${T}T12:30:00Z` });
  page['#ci-b'].focus();
  page['#ci-b'].click();
  await flush();
  assert.equal(page['#ci-b'].hidden, true);
  assert.equal(document.activeElement, page['#h-ci']);
});

test('K-08 the pressed button is busy while the request runs', async () => {
  await card({ rows: [row()] });
  let release;
  globalThis.__ci.rpc = (name) => (name === 'start_lunch' ? new Promise((r) => (release = () => r(row({ lunch_start: `${T}T07:00:00Z` })))) : Promise.resolve([]));
  page['#ci-a'].click();
  await flush();
  assert.equal(page['#ci-a'].getAttribute('aria-busy'), 'true');
  release();
  await flush();
  assert.equal(page['#ci-a'].getAttribute('aria-busy'), null);
});

test('K-09 the status line carries the result, and the notes use the shared wording', async () => {
  await card({ rows: [row({ lunch_start: `${T}T07:00:00Z`, lunch_end: `${T}T08:00:00Z` })] });
  server.reply.check_out = row({ lunch_start: `${T}T07:00:00Z`, lunch_end: `${T}T08:00:00Z`, check_out: `${T}T12:00:00Z` });
  page['#ci-a'].click(); // after lunch, "Check out" is the first button
  await flush();
  assert.equal(page['#status'].textContent, 'Checked out at 17:30. Worked 7 h 30 min.');
  assert.match(page['#ci-note'].textContent, /Short by 30 min/);
});

test('K-10 an open check-out from yesterday points to the fix request, not "your supervisor"', async () => {
  const y = new Date(Date.parse(`${T}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
  await card({ rows: [row({ att_date: y, check_in: `${y}T03:30:00Z` })] });
  assert.match(page['#ci-note'].textContent, /until a fix request is approved/);
  assert.doesNotMatch(page['#ci-note'].textContent, /supervisor fixes/);
});

test('K-11 check in without a position still calls check_in (the server decides)', async () => {
  await card();
  const seen = [];
  globalThis.__ci.rpc = async (name, args) => (seen.push([name, args]), name === 'get_checkins' ? [] : row());
  page['#ci-a'].click();
  await flush();
  const [, args] = seen.find(([n_]) => n_ === 'check_in');
  assert.deepEqual(args, { p_lat: null, p_lng: null, p_accuracy: null });
});

// ---- location pings (fake timers; the page's visibility is stubbed) ----
const pingCalls = () => calls.filter((c) => c === 'ping_location').length;
const withPosition = (t) => {
  Object.defineProperty(globalThis, 'navigator', { value: { geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 12.9, longitude: 77.5, accuracy: 20 } }) } }, configurable: true });
  t.after(() => delete globalThis.navigator);
};
const tickPing = async (ms) => {
  mock.timers.tick(ms);
  await flush();
  await flush();
};

test('K-12 one ping when the card shows, the next after 120 s, none while hidden, one when the page is visible again', async (t) => {
  withPosition(t);
  server.reply.ping_location = row({ zone_name: 'Site A' });
  await card({ rows: [row()] });
  assert.equal(pingCalls(), 1, 'on show');
  await tickPing(105_000);
  assert.equal(pingCalls(), 1, 'not yet at 105 s');
  await tickPing(15_000);
  assert.equal(pingCalls(), 2, 'at 120 s');
  document.visibilityState = 'hidden';
  await tickPing(300_000);
  assert.equal(pingCalls(), 2, 'none while hidden');
  document.visibilityState = 'visible';
  document.fire();
  await flush();
  await flush();
  assert.equal(pingCalls(), 3, 'one at once on becoming visible');
});

test('K-13 an auto check-out answer says where and when, in the status region', async (t) => {
  withPosition(t);
  server.reply.ping_location = row({ check_out: `${T}T08:40:00Z`, auto_out: true }); // 14:10 India time
  await card({ rows: [row()] });
  assert.equal(page['#ci-loc'].textContent, 'You left the zone at 14:10 and were checked out.');
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /<p id="ci-loc"[^>]*role="status"/, 'the real element keeps role=status');
});

test('K-14 inside:false tells the person to go back; a missing inside keeps "Inside <zone>"', async (t) => {
  withPosition(t);
  server.reply.ping_location = row({ zone_name: 'Site A', inside: false });
  await card({ rows: [row()] });
  assert.match(page['#ci-text'].textContent, /You are outside the zone\. Go back or you will be checked out\./);
  assert.doesNotMatch(page['#ci-text'].textContent, /Inside Site A/);
  server.reply.ping_location = row({ zone_name: 'Site A' });
  await tickPing(120_000);
  assert.match(page['#ci-text'].textContent, /Inside Site A\./);
  assert.doesNotMatch(page['#ci-text'].textContent, /outside the zone/);
});

test('K-15 a ping that checks the person out moves focus from the hidden button to the card heading', async (t) => {
  withPosition(t);
  server.reply.ping_location = row({ check_out: `${T}T08:40:00Z`, auto_out: true });
  await card({ rows: [row()] });
  page['#ci-b'].hidden = false;
  document.activeElement = page['#ci-b'];
  server.rows = [row()];
  document.fire(); // re-read, then a forced ping
  await flush();
  await flush();
  assert.equal(page['#ci-b'].hidden, true);
  assert.equal(document.activeElement, page['#h-ci']);
});

test('K-16 "Finding your location..." shows in #ci-loc while the position is awaited', async (t) => {
  await card();
  let answer;
  Object.defineProperty(globalThis, 'navigator', { value: { geolocation: { getCurrentPosition: (ok) => (answer = ok) } }, configurable: true });
  t.after(() => delete globalThis.navigator);
  server.reply.check_in = row();
  page['#ci-a'].click();
  await flush();
  assert.equal(page['#ci-loc'].textContent, 'Finding your location...');
  answer({ coords: { latitude: 1, longitude: 2, accuracy: 10 } });
  await flush();
  assert.notEqual(page['#ci-loc'].textContent, 'Finding your location...');
});

test('K-17 the "not checked in" note is built from RULES', async () => {
  const keep = { ...RULES };
  try {
    Object.assign(RULES, { startMin: 8 * 60 + 30, graceMin: 10 });
    await card();
    assert.match(page['#ci-note'].textContent, /^Work is 8:30 to 17:30\. Late after 8:40\./);
  } finally {
    Object.assign(RULES, keep);
  }
  await card();
  assert.match(page['#ci-note'].textContent, /^Work is 9:00 to 18:00\. Late after 9:15\./);
});
