// The dashboard check-in card (js/checkin.js), driven in Node with a tiny fake page and a fake server.
// js/api.js (supabase-js from a CDN) is swapped for a stub by a loader hook; timers are Node's mock timers.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { indiaDate, RULES } from '../js/hours.js';

// Today is pinned to Wed 16 Dec 2026, 10:30 India time: the fixtures sit around that date, and no real date (a Sunday, the 1st, a year end) can change a result.
const PIN = Date.parse('2026-12-16T05:00:00Z');

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (s === './api.js' && (c.parentURL.includes('/js/checkin.js') || c.parentURL.includes('/js/my-zones.js'))) {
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

const STATE = { me: { id: 'u1', worker_type: 'labour' } }; // one object: the api stub is loaded once and keeps the first state it sees
let page, calls, argsSeen, server, confirms, answerYes, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const T = indiaDate(PIN);
const row = (o = {}) => ({ employee_id: 'u1', att_date: T, check_in: `${T}T03:30:00Z`, lunch_start: null, lunch_end: null, check_out: null, auto_out: false, ...o });

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: PIN });
  page = Object.fromEntries(['#ci-card', '#ci-sw', '#ci-sw-t', '#ci-text', '#ci-note', '#ci-ot', '#ci-loc', '#h-ci', '#alert', '#status'].map((id) => [id, new Node_(id)]));
  const listeners = [];
  globalThis.document = { visibilityState: 'visible', activeElement: null, querySelector: (s) => page[s], addEventListener: (t, f) => t === 'visibilitychange' && listeners.push(f), fire: () => listeners.forEach((f) => f()) };
  calls = [];
  argsSeen = [];
  confirms = [];
  globalThis.confirm = (m) => (confirms.push(m), answerYes);
  answerYes = true;
  server = { rows: [], reply: {}, fail: null };
  STATE.me = { id: 'u1', worker_type: 'labour' }; // labour: the card never closes on a Sunday, so most tests do not depend on the day they run
  delete STATE.holidays;
  globalThis.__ci = {
    state: STATE,
    rpc: async (name, args) => {
      calls.push(name);
      argsSeen.push([name, args]);
      if (name === 'get_checkins') return structuredClone(server.rows);
      if (name === 'get_attendance' && !server.fail?.[name]) return structuredClone(server.marks ?? []); // the person's marks for the month
      if (server.fail?.[name]) throw Object.assign(new Error(name), { code: server.fail[name] });
      return structuredClone(server.reply[name]);
    },
  };
});
afterEach(() => {
  mock.timers.reset();
  delete globalThis.confirm;
});

// a fresh copy of the module (its state is per module), started and shown
async function card({ rows = [], onChange } = {}) {
  server.rows = rows;
  const m = await import(`../js/checkin.js?n=${n++}`);
  m.init(onChange);
  await m.show();
  await flush();
  return m;
}

test('K-01 a second tap just after "Check in" does not ask to check out; after 1.5 s the switch works', async () => {
  await card();
  server.reply.check_in = row();
  server.reply.check_out = row({ check_out: `${T}T12:30:00Z` });
  page['#ci-sw'].click();
  await flush();
  assert.equal(page['#ci-sw'].getAttribute('aria-checked'), 'true');
  assert.equal(page['#ci-sw'].getAttribute('aria-disabled'), 'true', 'the switch is locked');
  page['#ci-sw'].click();
  await flush();
  assert.deepEqual(confirms, [], 'the locked switch does not even ask');
  assert.ok(!calls.includes('check_out'), 'the second tap did nothing');
  mock.timers.tick(1500);
  assert.equal(page['#ci-sw'].getAttribute('aria-disabled'), null);
  page['#ci-sw'].click();
  await flush();
  assert.ok(calls.includes('check_out'));
});

test('K-03 the lock survives a render in between (a ping) and ends by itself', async () => {
  const m = await card();
  server.reply.check_in = row();
  page['#ci-sw'].click();
  await flush();
  server.rows = [row()];
  document.fire(); // coming back to the page re-reads the card and renders again
  await flush();
  assert.equal(page['#ci-sw'].getAttribute('aria-disabled'), 'true');
  mock.timers.tick(1500);
  assert.equal(page['#ci-sw'].getAttribute('aria-disabled'), null);
  assert.ok(m);
});

test('K-04 a successful action tells the dashboard (onChange); a failed one does not', async () => {
  let changed = 0;
  // like the dashboard's re-read, onChange clears the message line when it starts: the result must still be said afterwards
  await card({ onChange: () => { changed++; page['#status'].textContent = ''; } });
  server.fail = { check_in: 'already_checked_in' };
  page['#ci-sw'].click();
  await flush();
  assert.equal(changed, 0);
  server.fail = null;
  server.reply.check_in = row();
  mock.timers.tick(1500);
  page['#ci-sw'].click();
  await flush();
  assert.equal(changed, 1);
  assert.match(page['#status'].textContent, /^Checked in at /, 'the result is said after onChange cleared the line');
});

test('K-05 after a refused action the card re-reads today and keeps the alert', async () => {
  await card();
  server.rows = [row()]; // done on another device
  server.fail = { check_in: 'already_checked_in' };
  page['#ci-sw'].click();
  await flush();
  assert.ok(page['#alert'].textContent.length > 0, 'the refusal is shown');
  assert.match(page['#ci-text'].textContent, /^Checked in at /, 'the card caught up with the server');
  assert.equal(page['#ci-sw'].getAttribute('aria-checked'), 'true');
});

test('K-06 coming back to the page picks up a check-in made elsewhere, without touching the alert or status', async () => {
  await card();
  page['#alert'].textContent = 'kept';
  server.rows = [row()];
  document.fire();
  await flush();
  assert.equal(page['#ci-sw'].getAttribute('aria-checked'), 'true');
  assert.equal(page['#alert'].textContent, 'kept');
});

test('K-08 the pressed switch is busy while the request runs', async () => {
  await card();
  let release;
  globalThis.__ci.rpc = (name) => (name === 'check_in' ? new Promise((r) => (release = () => r(row()))) : Promise.resolve([]));
  page['#ci-sw'].click();
  await flush();
  assert.equal(page['#ci-sw'].getAttribute('aria-busy'), 'true');
  release();
  await flush();
  assert.equal(page['#ci-sw'].getAttribute('aria-busy'), null);
});

test('K-09 the status line carries the result, and the notes use the shared wording', async () => {
  await card({ rows: [row({ lunch_start: `${T}T07:00:00Z`, lunch_end: `${T}T08:00:00Z` })] });
  server.reply.check_out = row({ lunch_start: `${T}T07:00:00Z`, lunch_end: `${T}T08:00:00Z`, check_out: `${T}T12:00:00Z` });
  page['#ci-sw'].click(); // an old day with a lunch: the lunch is still taken off the hours
  await flush();
  assert.equal(page['#status'].textContent, 'Checked out at 5:30 PM. Worked 7 h 30 min.');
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
  page['#ci-sw'].click();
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
  assert.equal(page['#ci-loc'].textContent, 'You left the zone at 2:10 PM and were checked out.');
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

test('K-16 "Finding your location..." shows in #ci-loc while the position is awaited', async (t) => {
  await card();
  let answer;
  Object.defineProperty(globalThis, 'navigator', { value: { geolocation: { getCurrentPosition: (ok) => (answer = ok) } }, configurable: true });
  t.after(() => delete globalThis.navigator);
  server.reply.check_in = row();
  page['#ci-sw'].click();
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
    assert.match(page['#ci-note'].textContent, /^Work is 8:30 AM to 5:30 PM\. Late after 8:40 AM\./);
  } finally {
    Object.assign(RULES, keep);
  }
  await card();
  assert.match(page['#ci-note'].textContent, /^Work is 9:00 AM to 6:00 PM\. Late after 9:15 AM\./);
});

// ---- the ON/OFF switch ----
const sw = () => page['#ci-sw'];
const state = () => [sw().getAttribute('aria-checked'), sw().getAttribute('aria-disabled'), page['#ci-sw-t'].textContent];

test('K-18 not checked in: switch OFF and enabled, it is a labelled switch in the real page', async () => {
  await card();
  assert.deepEqual(state(), ['false', null, 'OFF']);
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const tag = html.match(/<button id="ci-sw"[^>]*>/)[0];
  assert.match(tag, /type="button"/);
  assert.match(tag, /role="switch"/);
  assert.match(tag, /aria-labelledby="h-ci"/);
  assert.match(tag, /aria-describedby="ci-text"/);
  assert.doesNotMatch(tag, /\sdisabled|style=/);
  assert.match(html, /<span id="ci-sw-t"[^>]*aria-hidden="true"/);
  assert.ok(html.indexOf('id="ci-card"') > html.indexOf('class="dash-head"') && html.indexOf('id="ci-card"') < html.indexOf('id="dash-stats"'), 'the card sits between the heading and the stat numbers');
});

test('K-19 turning the switch OFF asks first; Cancel does nothing and it stays ON', async () => {
  await card({ rows: [row()] });
  assert.deepEqual(state(), ['true', null, 'ON']);
  answerYes = false;
  sw().click();
  await flush();
  assert.deepEqual(confirms, ['Check out now?']);
  assert.ok(!calls.includes('check_out'));
  assert.deepEqual(state(), ['true', null, 'ON']);
  assert.equal(page['#alert'].textContent, '');
});

test('K-20 OK on the question checks out; the switch flips only after success and is busy meanwhile', async () => {
  await card({ rows: [row()] });
  let release;
  globalThis.__ci.rpc = (name) => (name === 'check_out' ? new Promise((r) => (release = () => r(row({ check_out: `${T}T12:30:00Z` })))) : Promise.resolve([]));
  sw().click();
  await flush();
  assert.equal(sw().getAttribute('aria-busy'), 'true');
  assert.equal(sw().getAttribute('aria-checked'), 'true', 'still the server state while it runs');
  assert.equal(page['#ci-text'].textContent, 'Checking out…');
  release();
  await flush();
  assert.equal(sw().getAttribute('aria-busy'), null);
  assert.deepEqual(state(), ['false', 'true', 'OFF']);
});

test('K-21 checking in shows "Checking in…" and flips only after success', async () => {
  await card();
  let release;
  globalThis.__ci.rpc = (name) => (name === 'check_in' ? new Promise((r) => (release = () => r(row()))) : Promise.resolve([]));
  sw().click();
  await flush();
  assert.equal(sw().getAttribute('aria-checked'), 'false');
  assert.equal(sw().getAttribute('aria-busy'), 'true');
  assert.equal(page['#ci-text'].textContent, 'Checking in…');
  release();
  await flush();
  assert.deepEqual(state(), ['true', 'true', 'ON']); // locked for 1.5 s
  assert.match(page['#ci-text'].textContent, /^Checked in at /);
});

test('K-22 switched OFF: the switch stays enabled, status says the time and hours so far, a tap switches ON again (no question)', async () => {
  await card({ rows: [row({ check_out: `${T}T12:30:00Z` })] });
  assert.deepEqual(state(), ['false', null, 'OFF']);
  assert.equal(page['#ci-text'].textContent, 'Switched OFF at 6:00 PM. Worked 9 h 00 min so far today.');
  assert.match(page['#ci-note'].textContent, /Switch ON again/);
  server.reply.check_in = row({ away_secs: 600 });
  sw().click();
  await flush();
  assert.deepEqual(confirms, [], 'ON needs no question');
  assert.ok(calls.includes('check_in'));
  assert.equal(page['#ci-sw'].getAttribute('aria-checked'), 'true');
});

test('K-25 a refused check-in leaves the switch OFF with aria-checked="false" and the message shown', async () => {
  await card();
  for (const code of ['out_of_zone', 'location_unclear', 'rate_limited']) {
    server.fail = { check_in: code };
    sw().click();
    await flush();
    assert.deepEqual(state(), ['false', null, 'OFF'], code);
    assert.ok(page['#alert'].textContent.length > 0, code);
    assert.equal(sw().getAttribute('aria-busy'), null);
  }
});

test('K-26 a network error on check-out keeps the switch ON', async () => {
  await card({ rows: [row()] });
  server.fail = { check_out: 'network' };
  sw().click();
  await flush();
  assert.deepEqual(state(), ['true', null, 'ON']);
  assert.ok(page['#alert'].textContent.length > 0);
});

test('K-27 an automatic check-out shows the switch OFF with the reason', async (t) => {
  withPosition(t);
  server.reply.ping_location = row({ check_out: `${T}T08:40:00Z`, auto_out: true });
  await card({ rows: [row()] });
  assert.deepEqual(state(), ['false', null, 'OFF']);
  assert.equal(page['#ci-loc'].textContent, 'You left the zone at 2:10 PM and were checked out.');
});

test('K-28 a second tap while the check-out runs does not ask again', async () => {
  await card({ rows: [row()] });
  let release;
  globalThis.__ci.rpc = (name) => (name === 'check_out' ? new Promise((r) => (release = () => r(row({ check_out: `${T}T12:30:00Z` })))) : Promise.resolve([]));
  sw().click();
  await flush();
  sw().click();
  await flush();
  assert.equal(confirms.length, 1, 'asked once');
  release();
  await flush();
  assert.deepEqual(state(), ['false', 'true', 'OFF']);
});

// ---- Sundays and company holidays ----
const at = (iso) => mock.timers.setTime(Date.parse(iso)); // 2026-12-20 is a Sunday, 2026-12-24 a Thursday

test('K-21 staff on a Sunday: the switch is off with the closed sentence, and tapping it calls nothing', async () => {
  at('2026-12-20T05:00:00Z');
  STATE.me.worker_type = 'staff';
  await card();
  assert.equal(page['#ci-sw'].attrs['aria-disabled'], 'true');
  assert.match(page['#ci-note'].textContent, /Today is Sunday, a holiday\. Check-in is not available\./);
  assert.doesNotMatch(page['#ci-note'].textContent, /uses your location/);
  page['#ci-sw'].click();
  await flush();
  assert.equal(calls.includes('check_in'), false);
});

test('K-22 labour on a Sunday checks in, and the card says the work goes to HR', async () => {
  at('2026-12-20T05:00:00Z');
  await card(); // labour (the default of these tests)
  assert.equal(page['#ci-sw'].attrs['aria-disabled'], undefined);
  assert.match(page['#ci-note'].textContent, /Today is a holiday\. Your work today goes to HR for approval\./);
  server.reply.check_in = row({ att_date: '2026-12-20', check_in: '2026-12-20T03:30:00Z' });
  page['#ci-sw'].click();
  await flush();
  assert.equal(calls.includes('check_in'), true);
});

test('K-23 staff on a company holiday (not a Sunday) check in, with the same sentence', async () => {
  at('2026-12-24T05:00:00Z');
  STATE.me.worker_type = 'staff';
  STATE.holidays = new Set(['2026-12-24']);
  await card();
  assert.equal(page['#ci-sw'].attrs['aria-disabled'], undefined);
  assert.match(page['#ci-note'].textContent, /Your work today goes to HR for approval\./);
});

test('K-24 a normal day has no holiday sentence', async () => {
  at('2026-12-23T05:00:00Z');
  await card();
  assert.doesNotMatch(page['#ci-note'].textContent, /holiday/i);
});

// ---- "(late)" and "Late after" do not apply on a Sunday or company holiday ----
test('K-29 checked in at 10:00 AM on a Sunday (labour) or a company holiday: no "(late)"; the same time on a normal day is late', async () => {
  for (const [iso, holidays, late] of [['2026-12-20', [], false], ['2026-12-24', ['2026-12-24'], false], ['2026-12-23', [], true]]) {
    at(`${iso}T06:00:00Z`);
    STATE.holidays = new Set(holidays);
    await card({ rows: [row({ att_date: iso, check_in: `${iso}T04:30:00Z` })] });
    assert.equal(/\(late\)/.test(page['#ci-text'].textContent), late, iso);
  }
});

test('K-30 not checked in on a Sunday (labour) or a company holiday: the note does not say "Late after"; a normal day still does', async () => {
  for (const [iso, holidays, rule] of [['2026-12-20', [], false], ['2026-12-24', ['2026-12-24'], false], ['2026-12-23', [], true]]) {
    at(`${iso}T03:00:00Z`);
    STATE.holidays = new Set(holidays);
    await card();
    assert.equal(/Late after/.test(page['#ci-note'].textContent), rule, iso);
    assert.equal(/Work is /.test(page['#ci-note'].textContent), rule, iso);
  }
});

test('K-31 the status line after check-in has no "(late)" on a Sunday or company holiday, and keeps it on a normal day', async () => {
  for (const [iso, holidays, late] of [['2026-12-20', [], false], ['2026-12-24', ['2026-12-24'], false], ['2026-12-23', [], true]]) {
    at(`${iso}T03:00:00Z`);
    STATE.holidays = new Set(holidays);
    await card();
    server.reply.check_in = row({ att_date: iso, check_in: `${iso}T04:30:00Z` });
    page['#ci-sw'].click();
    await flush();
    assert.equal(/\(late\)/.test(page['#status'].textContent), late, iso);
  }
});

// ---- check-in v2: ON again, after 6:30 PM, the Overtime label, the position with the OFF ----
const clockAt = (hhmmZ) => mock.timers.setTime(Date.parse(`${T}T${hhmmZ}:00Z`)); // 13:30Z is 7:00 PM in India

test('K-32 hours so far count the time switched OFF: away_secs comes off', async () => {
  await card({ rows: [row({ check_out: `${T}T12:30:00Z`, away_secs: 3600 })] });
  assert.equal(page['#ci-text'].textContent, 'Switched OFF at 6:00 PM. Worked 8 h 00 min so far today.');
  assert.match(page['#ci-note'].textContent, /Switched off 1 h 00 min\./);
});

test('K-33 after 6:30 PM a labourer can switch ON, and the Overtime label shows while ON', async () => {
  clockAt('13:30');
  await card({ rows: [row({ check_out: `${T}T12:00:00Z` })] });
  assert.equal(page['#ci-ot'].hidden, true, 'OFF: no label');
  assert.deepEqual(state(), ['false', null, 'OFF']);
  server.reply.check_in = row({ check_out: null, away_secs: 5400 });
  sw().click();
  await flush();
  assert.equal(page['#ci-sw'].getAttribute('aria-checked'), 'true');
  assert.equal(page['#ci-ot'].hidden, false, 'ON after 6:30 PM: Overtime');
});

test('K-34 before 6:30 PM there is no Overtime label', async () => {
  clockAt('12:59'); // 6:29 PM
  await card({ rows: [row()] });
  assert.equal(page['#ci-ot'].hidden, true);
});

test('K-35 after 6:30 PM admin staff cannot switch ON: greyed out with "Check-in is not allowed for you.", first ON or again', async () => {
  clockAt('13:30');
  STATE.me = { id: 'u1', worker_type: 'staff' };
  for (const rows of [[], [row({ check_out: `${T}T12:30:00Z` })]]) {
    await card({ rows });
    assert.equal(page['#ci-sw'].getAttribute('aria-disabled'), 'true');
    assert.match(page['#ci-note'].textContent, /Check-in is not allowed for you\./);
    sw().click();
    await flush();
    assert.ok(!calls.includes('check_in'));
  }
});

test('K-36 the OFF sends the position when there is one, null when there is none; it never waits more than 2 s', async (t) => {
  withPosition(t);
  server.reply.check_out = row({ check_out: `${T}T12:30:00Z` });
  await card({ rows: [row()] });
  sw().click();
  await flush();
  assert.deepEqual(argsSeen.find(([n_]) => n_ === 'check_out')[1], { p_lat: 12.9, p_lng: 77.5, p_accuracy: 20 });
});

test('K-37 a position that never comes does not block the OFF', async (t) => {
  Object.defineProperty(globalThis, 'navigator', { value: { geolocation: { getCurrentPosition: () => {} } }, configurable: true }); // never answers
  t.after(() => delete globalThis.navigator);
  server.reply.check_out = row({ check_out: `${T}T12:30:00Z` });
  await card({ rows: [row()] });
  sw().click();
  await flush();
  assert.ok(!calls.includes('check_out'), 'still waiting for the position');
  mock.timers.tick(2000);
  await flush();
  assert.ok(calls.includes('check_out'), 'sent after 2 s without it');
  assert.deepEqual(argsSeen.find(([n_]) => n_ === 'check_out')[1], { p_lat: null, p_lng: null, p_accuracy: null });
});

test('K-38 check_in before the joining date or after the last working day is refused with a sentence that says why', async () => {
  await card();
  server.fail = { check_in: 'not_employed' };
  page['#ci-sw'].click();
  await flush();
  assert.equal(page['#alert'].textContent, 'You can check in only between your joining date and your last working day.');
});

// ---- Spec R3: the card says when the day costs half a day ----
const lateRow = (iso, utc) => row({ att_date: iso, check_in: `${iso}T${utc}:00Z` });

test('K-R3a one hour late: "(late)" stays and the card says 0.5 day deducted (1 hour late)', async () => {
  at('2026-12-23T06:00:00Z');
  await card({ rows: [lateRow('2026-12-23', '04:30')] }); // 10:00 AM
  assert.match(page['#ci-text'].textContent, /\(late\)\. 0\.5 day deducted \(1 hour late\)\./);
  await card({ rows: [lateRow('2026-12-23', '04:29')] }); // 9:59 AM
  assert.doesNotMatch(page['#ci-text'].textContent, /deducted/);
});

test('K-R3b the 3rd late day of the month says 0.5 day deducted (3rd late); the 2nd does not', async () => {
  at('2026-12-23T06:00:00Z');
  const earlier = [lateRow('2026-12-21', '04:00'), lateRow('2026-12-22', '04:00')];
  await card({ rows: [...earlier, lateRow('2026-12-23', '04:00')] });
  assert.match(page['#ci-text'].textContent, /\(late\)\. 0\.5 day deducted \(3rd late\)\./);
  await card({ rows: [earlier[1], lateRow('2026-12-23', '04:00')] });
  assert.doesNotMatch(page['#ci-text'].textContent, /deducted/);
  assert.match(page['#ci-text'].textContent, /\(late\)/);
});

test('K-R3c the card reads the month from the 1st, so it can count the lates; and a holiday or Sunday does not count', async () => {
  at('2026-12-23T06:00:00Z');
  STATE.holidays = new Set(['2026-12-21']);
  await card({ rows: [lateRow('2026-12-20', '04:00'), lateRow('2026-12-21', '04:00'), lateRow('2026-12-23', '04:00')] }); // Sunday 20, holiday 21
  assert.doesNotMatch(page['#ci-text'].textContent, /deducted/);
  const ask = argsSeen.filter(([n]) => n === 'get_checkins').at(-1)[1];
  assert.equal(ask.p_from, '2026-12-01');
});

test('K-R3d the line after Check in says it too for an hour-late check-in, and nothing for a late one', async () => {
  at('2026-12-23T03:00:00Z');
  await card();
  server.reply.check_in = lateRow('2026-12-23', '04:30');
  page['#ci-sw'].click();
  await flush();
  assert.match(page['#status'].textContent, /\(late\)\. 0\.5 day deducted \(1 hour late\)\./);
  await card();
  server.reply.check_in = lateRow('2026-12-23', '04:00');
  page['#ci-sw'].click();
  await flush();
  assert.doesNotMatch(page['#status'].textContent, /deducted/);
});

// ---- Spec R2: an OD with a time window ----
test('K-R2a the card says the OD window when my_zones gives one, and says nothing about OD when it does not or cannot answer', async () => {
  server.reply.my_zones = { zones: [], od: { from: '10:00', to: '16:00' } };
  await card();
  assert.match(page['#ci-note'].textContent, /OD today, 10:00 AM to 4:00 PM: check-in works anywhere in this time\. After 4:00 PM, be inside a work zone or you are checked out\./);
  server.reply.my_zones = { zones: [], od: null };
  await card();
  assert.doesNotMatch(page['#ci-note'].textContent, /OD today/);
  server.fail = { my_zones: 'network' };
  await card();
  assert.doesNotMatch(page['#ci-note'].textContent, /OD today/);
  assert.match(page['#ci-text'].textContent, /./, 'the card still works when my_zones fails');
});

// ---- Spec S: inside the Android app ----
// The native shell is faked: window.Capacitor, and a background-location plugin whose readings the test pushes by hand.
async function app(t, rows = []) {
  const { stopTracking } = await import('../js/app-mode.js');
  let push = null;
  const log = [];
  globalThis.Capacitor = {
    isNativePlatform: () => true,
    registerPlugin: () => ({ addWatcher: async (o, cb) => (log.push('add'), (push = cb), 'w'), removeWatcher: async () => log.push('remove') }),
  };
  t.after(async () => { await stopTracking(); delete globalThis.Capacitor; });
  const m = await card({ rows });
  return { m, log, send: (o = {}) => push({ latitude: 12.9, longitude: 77.5, accuracy: 20, simulated: false, ...o }) };
}

test('K-S1 in the app, check-in tells the server so (p_app) and starts the location service; the website sends no marker', async (t) => {
  const a = await app(t);
  server.reply.check_in = row();
  page['#ci-sw'].click();
  await flush(); await flush();
  const [, args] = argsSeen.find(([n_]) => n_ === 'check_in');
  assert.equal(args.p_app, true);
  assert.deepEqual(a.log, ['add']);
  delete globalThis.Capacitor;
  await card();
  page['#ci-sw'].click();
  await flush(); await flush();
  const web = argsSeen.filter(([n_]) => n_ === 'check_in').at(-1)[1];
  assert.equal('p_app' in web, false, 'the website never sends the marker');
});

test('K-S2 already checked in when the app opens: the service starts at once', async (t) => {
  const a = await app(t, [row()]);
  assert.deepEqual(a.log, ['add']);
});

test('K-S2b not checked in: the service is not started', async (t) => {
  const b = await app(t, []);
  assert.deepEqual(b.log, []);
});

test('K-S3 a reading from the service goes to ping_location, and a mock reading goes nowhere', async (t) => {
  server.reply.ping_location = row();
  const a = await app(t, [row()]);
  await flush();
  a.send({ simulated: true });
  await flush();
  assert.equal(pingCalls(), 0);
  a.send();
  await flush();
  const [, args] = argsSeen.find(([n_]) => n_ === 'ping_location');
  assert.deepEqual(args, { p_lat: 12.9, p_lng: 77.5, p_accuracy: 20 });
});

test('K-S4 the page itself does not ping in the app (the service does), even when it comes back to the screen', async (t) => {
  withPosition(t);
  const a = await app(t, [row()]);
  globalThis.document.fire?.();
  mock.timers.tick(5 * 60 * 1000);
  await flush();
  assert.equal(pingCalls(), 0);
  assert.equal(a.log.length, 1);
});

test('K-S5 check-out stops the service', async (t) => {
  const a = await app(t, [row()]);
  server.reply.check_out = row({ check_out: `${T}T07:00:00Z` });
  page['#ci-sw'].click();
  await flush(); await flush();
  assert.deepEqual(a.log, ['add', 'remove']);
});

test('K-S6 an automatic check-out (a ping answers with a check_out) stops the service', async (t) => {
  server.reply.ping_location = row({ check_out: `${T}T07:00:00Z`, auto_out: true });
  const a = await app(t, [row()]);
  await flush();
  a.send();
  await flush(); await flush();
  assert.deepEqual(a.log, ['add', 'remove']);
});

// ---- F1 fix: a day marked PERM or HL costs nothing, as in payroll; unknown marks say nothing ----
test('K-F1a a PERM day at 10:30: the card, the line after Check in and the notes after switching OFF say no deduction', async () => {
  at('2026-12-23T06:00:00Z');
  server.marks = [{ att_date: '2026-12-23', status: 'PERM' }];
  await card({ rows: [lateRow('2026-12-23', '05:00')] }); // 10:30 AM
  assert.match(page['#ci-text'].textContent, /\(late\)/);
  assert.doesNotMatch(page['#ci-text'].textContent, /deducted/);
  await card();
  server.reply.check_in = lateRow('2026-12-23', '05:00');
  page['#ci-sw'].click();
  await flush();
  assert.doesNotMatch(page['#status'].textContent, /deducted/);
  await card({ rows: [row({ att_date: '2026-12-23', check_in: '2026-12-23T05:00:00Z', check_out: '2026-12-23T12:00:00Z' })] });
  assert.doesNotMatch(page['#ci-text'].textContent + page['#ci-note'].textContent, /deducted/);
  assert.equal(argsSeen.filter(([n_]) => n_ === 'get_attendance').at(-1)[1].p_from, '2026-12-01', 'marks are read from the 1st of the month');
});

test('K-F1b an earlier PERM day does not count toward the 3rd late', async () => {
  at('2026-12-23T06:00:00Z');
  server.marks = [{ att_date: '2026-12-21', status: 'PERM' }];
  await card({ rows: [lateRow('2026-12-21', '04:00'), lateRow('2026-12-22', '04:00'), lateRow('2026-12-23', '04:00')] });
  assert.doesNotMatch(page['#ci-text'].textContent, /deducted/, 'only the 2nd late counts');
  server.marks = [{ att_date: '2026-12-21', status: 'CL' }];
  await card({ rows: [lateRow('2026-12-21', '04:00'), lateRow('2026-12-22', '04:00'), lateRow('2026-12-23', '04:00')] });
  assert.match(page['#ci-text'].textContent, /3rd late/, 'a leave day with a check-in still counts, as in payroll');
});

test('K-F1c when the marks cannot be read, no deduction is shown (and the card still works)', async () => {
  at('2026-12-23T06:00:00Z');
  server.fail = { get_attendance: 'network' };
  await card({ rows: [lateRow('2026-12-23', '04:30')] });
  assert.match(page['#ci-text'].textContent, /Checked in at 10:00 AM \(late\)\./);
  assert.doesNotMatch(page['#ci-text'].textContent, /deducted/);
});

test('K-F1d after switching OFF the notes keep saying the deduction (1 hour late and the 3rd late)', async () => {
  at('2026-12-23T13:00:00Z');
  const out = (d, i) => row({ att_date: d, check_in: `${d}T${i}:00Z`, check_out: `${d}T12:00:00Z` });
  await card({ rows: [out('2026-12-23', '04:30')] });
  assert.match(page['#ci-note'].textContent, /0\.5 day deducted \(1 hour late\)\./);
  await card({ rows: [lateRow('2026-12-21', '04:00'), lateRow('2026-12-22', '04:00'), out('2026-12-23', '04:00')] });
  assert.match(page['#ci-note'].textContent, /0\.5 day deducted \(3rd late\)\./);
});
