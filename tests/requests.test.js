// The Requests section (js/requests.js) driven in Node: a fake page, a fake server, js/api.js and js/dashboard.js stubbed by a loader hook.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { today, addDays } from '../js/dom.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/requests.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__rq.rpc(...a);'), shortCircuit: true };
      if (c.parentURL.includes('/js/requests.js') && s === './dashboard.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const invalidate = () => globalThis.__rq.invalidated++;'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.fns = []; this.textContent = ''; this.value = ''; this.dataset = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { if (t === 'click') this.fns.push(f); else (this.ev ??= {})[t] = f; }
  click() { this.fns.forEach((f) => f()); }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
  text() { return this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(''); }
}

let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const req = (o = {}) => ({ id: 7, employee_id: 'e1', full_name: 'Eve One', att_date: '2026-12-15', field: 'check_in', new_time: '2026-12-15T03:35:00+00:00', reason: 'Phone died', status: 'pending', decided_by_name: null, decided_at: null, created_at: '2026-12-15T04:00:00+00:00', can_decide: true, ...o });

beforeEach(() => {
  page = Object.fromEntries(['#sec-requests', '#req-filter', '#req-table tbody', '#alert', '#status'].map((s) => [s, new N()]));
  page['#req-filter'].value = 'pending';
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  server = { list: [req()], fail: null, calls: [] };
  globalThis.__rq = {
    invalidated: 0,
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (name === 'get_corrections') return structuredClone(server.list);
      if (server.fail) {
        const code = server.fail;
        server.list = server.list.filter((r) => code !== 'already_decided');
        throw Object.assign(new Error(code), { code });
      }
      server.list = [];
      return {};
    },
  };
});

const open = async () => {
  const m = await import(`../js/requests.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
};
const button = (label) => page['#req-table tbody'].all().find((b) => b.tag === 'button' && b.attrs['aria-label']?.startsWith(label));

test('R-01 each row shows the person, the day, the change in India time, and Approve and Reject with full names', async () => {
  await open();
  assert.match(page['#req-table tbody'].text(), /Eve One.*15 Dec 2026.*Check-in to 09:05.*Phone died/);
  assert.equal(button('Approve').attrs['aria-label'], 'Approve Eve One, Check-in to 09:05 on 15 Dec 2026');
  assert.ok(button('Reject'));
});

test('R-02 no buttons when can_decide is false or the request is no longer waiting', async () => {
  server.list = [req({ can_decide: false }), req({ id: 8, status: 'approved', can_decide: true })];
  await open();
  assert.equal(page['#req-table tbody'].all().filter((b) => b.tag === 'button').length, 0);
  assert.match(page['#req-table tbody'].text(), /Not yours to decide/);
});

test('R-03 approve sends p_id and p_approve, reloads the list, says the result, and keeps focus on the filter', async () => {
  await open();
  button('Approve').click();
  await flush();
  assert.deepEqual(server.calls.find(([c]) => c === 'decide_correction')[1], { p_id: 7, p_approve: true });
  assert.match(page['#status'].textContent, /^Approved: Eve One, Check-in to 09:05 on 15 Dec 2026\.$/);
  assert.match(page['#req-table tbody'].text(), /No requests are waiting/);
  assert.equal(document.activeElement, page['#req-filter']);
});

test('R-04 approving a forgotten check-in tells the dashboard its numbers are stale; reject or another field does not', async () => {
  await open();
  button('Reject').click();
  await flush();
  assert.equal(globalThis.__rq.invalidated, 0, 'reject');
  server.list = [req({ field: 'check_out' })];
  await open();
  button('Approve').click();
  await flush();
  assert.equal(globalThis.__rq.invalidated, 0, 'a check-out');
  server.list = [req()];
  await open();
  button('Approve').click();
  await flush();
  assert.equal(globalThis.__rq.invalidated, 1, 'a check-in');
});

test('R-05 someone else decided first: the message stays and the list is reloaded', async () => {
  await open();
  server.fail = 'already_decided';
  button('Approve').click();
  await flush();
  assert.equal(page['#alert'].textContent, 'Someone has already decided this request.');
  assert.match(page['#req-table tbody'].text(), /No requests are waiting/);
  assert.equal(globalThis.__rq.invalidated, 0);
});

test('R-06 an approval that breaks the day\'s time order is explained, and nothing is invalidated', async () => {
  await open();
  server.fail = 'invalid_input';
  button('Approve').click();
  await flush();
  assert.match(page['#alert'].textContent, /does not fit the day's other times/);
  assert.equal(globalThis.__rq.invalidated, 0);
});

test("R-07 a race on a supervisor's 7-day window (date_locked) shows a Requests text and reloads the list", async () => {
  await open();
  const before = server.calls.filter(([c]) => c === 'get_corrections').length;
  server.fail = 'date_locked';
  button('Approve').click();
  await flush();
  assert.equal(page['#alert'].textContent, 'This request is older than 7 days, so only HR can decide it. Nothing was changed.');
  assert.equal(server.calls.filter(([c]) => c === 'get_corrections').length, before + 1, 'the list was read again');
  assert.equal(globalThis.__rq.invalidated, 0);
});

test('R-08 the filter changed while a load was running: the list is loaded again for the value now chosen', async () => {
  const m = await import(`../js/requests.js?n=${n++}`);
  m.init();
  const lists = { pending: [req()], approved: [req({ id: 9, status: 'approved', full_name: 'Ann Approved' })] };
  let release;
  const first = new Promise((r) => (release = r));
  let slow = true;
  globalThis.__rq.rpc = async (name, args) => {
    server.calls.push([name, args]);
    if (slow) { slow = false; await first; }
    return structuredClone(lists[args.p_status]);
  };
  const shown = m.show(); // loads "pending"
  page['#req-filter'].value = 'approved';
  page['#req-filter'].ev.change(); // the busy guard ignores this one
  release();
  await shown;
  await flush();
  assert.equal(server.calls.at(-1)[1].p_status, 'approved');
  assert.match(page['#req-table tbody'].text(), /Ann Approved/);
  assert.doesNotMatch(page['#req-table tbody'].text(), /Eve One/);
});

test('R-09 a double click on Approve decides once and reloads once', async () => {
  await open();
  const reads = () => server.calls.filter(([c]) => c === 'get_corrections').length;
  const before = reads();
  button('Approve').click();
  button('Approve').click();
  await flush();
  assert.equal(server.calls.filter(([c]) => c === 'decide_correction').length, 1);
  assert.equal(reads(), before + 1);
});

test('R-10 a supervisor sees "HR decides this one" on a waiting team request older than 7 days, "Not yours to decide" otherwise', async () => {
  server.list = [req({ can_decide: false, att_date: addDays(today(), -8) }), req({ id: 8, can_decide: false, att_date: addDays(today(), -7) })];
  await open();
  const rows = page['#req-table tbody'].kids.map((r) => r.text());
  assert.match(rows[0], /HR decides this one/);
  assert.match(rows[1], /Not yours to decide/);
});
