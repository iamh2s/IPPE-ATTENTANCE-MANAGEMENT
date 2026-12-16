// Zones and location pings: the pure rules (js/geo.js, js/hours.js). No browser, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PING_MS, MAX_ACCURACY_M, shouldPing, accuracyOk, zoneProblem, scopeLabel, whereError } from '../js/geo.js';
import { overtimeMinutes, netMinutes } from '../js/hours.js';

const T = (hm) => `2026-12-16T${hm}:00Z`;

test('Z-01 a ping goes out every 2 minutes, only while checked in and not on lunch', () => {
  assert.equal(PING_MS, 120_000);
  const base = { visible: true, last: 1_000_000, now: 1_000_000 + PING_MS };
  assert.equal(shouldPing({ ...base, stage: 'working' }), true);
  assert.equal(shouldPing({ ...base, stage: 'out' }), true, 'back from lunch counts as checked in');
  for (const stage of ['in', 'lunch', 'done']) assert.equal(shouldPing({ ...base, stage }), false, stage);
});

test('Z-02 not before 2 minutes have passed, and never while the page is hidden', () => {
  const base = { stage: 'working', last: 1_000_000 };
  assert.equal(shouldPing({ ...base, now: 1_000_000 + PING_MS - 1, visible: true }), false);
  assert.equal(shouldPing({ ...base, now: 1_000_000 + PING_MS * 5, visible: false }), false);
});

test('Z-03 the first ping (none sent yet) is due at once', () => {
  assert.equal(shouldPing({ stage: 'working', visible: true, last: null, now: 5 }), true);
});

test('Z-04 coming back to the page forces one at once, still only when checked in and not on lunch', () => {
  const now = 1_000_000;
  assert.equal(shouldPing({ stage: 'working', visible: true, last: now - 1000, now, force: true }), true);
  assert.equal(shouldPing({ stage: 'lunch', visible: true, last: null, now, force: true }), false);
  assert.equal(shouldPing({ stage: 'done', visible: true, last: null, now, force: true }), false);
  assert.equal(shouldPing({ stage: 'working', visible: false, last: null, now, force: true }), false);
});

test('Z-05 a position worse than 150 m is not good enough to fill a zone', () => {
  assert.equal(MAX_ACCURACY_M, 150);
  for (const m of [1, 20, 150]) assert.equal(accuracyOk(m), true, String(m));
  for (const m of [150.5, 151, 5000, NaN, undefined, null, -1]) assert.equal(accuracyOk(m), false, String(m));
});

test('Z-06 zone form checks: name, latitude, longitude, radius 100 to 2000', () => {
  const ok = { name: 'Site A gate', lat: '12.9716', lng: '77.5946', radius: '150' };
  assert.equal(zoneProblem(ok), '');
  assert.equal(zoneProblem({ ...ok, radius: '100' }), '');
  assert.equal(zoneProblem({ ...ok, radius: '2000' }), '');
  assert.match(zoneProblem({ ...ok, name: '   ' }), /name/i);
  assert.match(zoneProblem({ ...ok, lat: '91' }), /latitude/i);
  assert.match(zoneProblem({ ...ok, lat: '' }), /latitude/i);
  assert.match(zoneProblem({ ...ok, lng: '-181' }), /longitude/i);
  assert.match(zoneProblem({ ...ok, lng: 'abc' }), /longitude/i);
  assert.match(zoneProblem({ ...ok, radius: '99' }), /radius/i);
  assert.match(zoneProblem({ ...ok, radius: '2001' }), /radius/i);
  assert.match(zoneProblem({ ...ok, radius: '150.5' }), /radius/i);
});

test('Z-07 "Applies to" wording', () => {
  assert.equal(scopeLabel('everyone', 'hr'), 'Everyone');
  assert.equal(scopeLabel('everyone', 'supervisor'), 'Everyone');
  assert.equal(scopeLabel('team', 'supervisor'), 'Your team');
  assert.equal(scopeLabel('team', 'hr'), 'One team');
});

test('Z-09 location error wording tells the person what to do', () => {
  assert.match(whereError('denied'), /allow/i);
  assert.match(whereError('timeout'), /time/i);
  assert.match(whereError('unavailable'), /location/i);
  assert.match(whereError(undefined), /location/i);
});

test('Z-10 an auto check-out counts no overtime; a real check-out still does', () => {
  const day = { check_in: T('03:30'), check_out: T('13:30') }; // 10 hours
  const net = netMinutes(day);
  assert.equal(net, 600);
  assert.equal(overtimeMinutes(net, { ...day, auto_out: false }), 120);
  assert.equal(overtimeMinutes(net, day), 120, 'no auto_out field at all (old rows)');
  assert.equal(overtimeMinutes(net, { ...day, auto_out: true }), 0);
  assert.equal(overtimeMinutes(net), 120, 'the old one-argument call is unchanged');
  assert.equal(overtimeMinutes(null, { auto_out: true }), 0);
});

test('Z-11 here() gives up after 30 s when the browser never answers (a permission prompt left open)', async (t) => {
  const { here } = await import('../js/geo.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  Object.defineProperty(globalThis, 'navigator', { value: { geolocation: { getCurrentPosition: () => {} } }, configurable: true });
  t.after(() => delete globalThis.navigator);
  let result;
  here().then((r) => (result = r));
  t.mock.timers.tick(29_999);
  await new Promise((r) => setImmediate(r));
  assert.equal(result, undefined, 'still waiting at 29.999 s');
  t.mock.timers.tick(1);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(result, { error: 'timeout' });
});
