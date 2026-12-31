// The Requests section (js/requests.js) driven in Node: a fake page, a fake server, js/api.js and js/dashboard.js stubbed by a loader hook.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { today, addDays } from '../js/dom.js';

// Today is pinned to Wed 16 Dec 2026, 10:30 India time: the fixtures sit around that date, and no real date (a Sunday, the 1st, a year end) can change a result.
const PIN = Date.parse('2026-12-16T05:00:00Z');

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/requests.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__rq.rpc(...a); export const state = globalThis.__rq.state;'), shortCircuit: true };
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

const STATE = { me: { id: 'boss' }, codeOf: new Map([['CL', { label: 'Casual leave' }]]) }; // one object: the api stub is loaded once
let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const leave = (o = {}) => ({ id: 21, employee_id: 'e2', full_name: 'Raj Two', code: 'CL', from_date: '2026-12-17', to_date: '2026-12-19', days: 3, reason: 'Wedding', status: 'pending', decided_by_name: null, created_at: '2026-12-16T05:00:00+00:00', can_decide: true, ...o });
const req = (o = {}) => ({ id: 7, employee_id: 'e1', full_name: 'Eve One', att_date: '2026-12-15', field: 'check_in', new_time: '2026-12-15T03:35:00+00:00', reason: 'Phone died', status: 'pending', decided_by_name: null, decided_at: null, created_at: '2026-12-15T04:00:00+00:00', can_decide: true, ...o });

afterEach(() => mock.timers.reset());
beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: PIN });
  page = Object.fromEntries(['#sec-requests', '#req-filter', '#req-table tbody', '#alert', '#status'].map((s) => [s, new N()]));
  page['#req-filter'].value = 'pending';
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  server = { list: [req()], leaves: [], ods: [], ots: [], perms: [], hws: [], balance: [], fail: null, calls: [] };
  delete STATE.me.role;
  globalThis.__rq = {
    state: STATE,
    invalidated: 0,
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (name === 'get_corrections') return structuredClone(server.list);
      if (name === 'get_leave_requests') return structuredClone(server.leaves);
      if (name === 'get_leave_balance') return structuredClone(server.balance);
      if (name === 'get_od_requests') return structuredClone(server.ods);
      if (name === 'get_overtime') return structuredClone(server.ots);
      if (name === 'get_permissions') return structuredClone(server.perms);
      if (name === 'get_holiday_work_requests') return structuredClone(server.hws);
      if (server.fail) {
        const code = server.fail;
        server.list = server.list.filter((r) => code !== 'already_decided');
        throw Object.assign(new Error(code), { code });
      }
      if (name === 'decide_leave') {
        server.leaves = [];
        return { written: 2, skipped: [{ date: '2026-12-19', why: 'marked' }] };
      }
      if (name === 'decide_od') server.ods = [];
      else if (name === 'decide_overtime') server.ots = [];
      else if (name === 'decide_permission') server.perms = [];
      else if (name === 'decide_holiday_work') server.hws = [];
      else server.list = [];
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
  assert.match(page['#req-table tbody'].text(), /Eve One.*15 Dec 2026.*Check-in to 9:05 AM.*Phone died/);
  assert.equal(button('Approve').attrs['aria-label'], 'Approve Eve One, Check-in to 9:05 AM on 15 Dec 2026');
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
  assert.match(page['#status'].textContent, /^Approved: Eve One, Check-in to 9:05 AM on 15 Dec 2026\.$/);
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

test('R-08 leave requests are listed next to the time fixes: the person, the range, the leave and days, the reason', async () => {
  server.leaves = [leave()];
  await open();
  assert.deepEqual(server.calls.filter(([c]) => c === 'get_leave_requests').map(([, a]) => a), [{ p_status: 'pending' }]);
  const t = page['#req-table tbody'].text();
  assert.match(t, /Eve One.*Check-in to 9:05 AM/);
  assert.match(t, /Raj Two.*17 Dec 2026 to 19 Dec 2026.*Casual leave, 3 days.*Wedding/);
  assert.equal(button('Approve Raj Two').attrs['aria-label'], 'Approve Raj Two, Casual leave, 3 days, 17 Dec 2026 to 19 Dec 2026');
});

test('R-09 approving leave calls decide_leave and says how many days were marked and what was skipped; the dashboard is told', async () => {
  server.list = [];
  server.leaves = [leave()];
  await open();
  button('Approve Raj Two').click();
  await flush();
  assert.deepEqual(server.calls.find(([c]) => c === 'decide_leave'), ['decide_leave', { p_id: 21, p_approve: true }]);
  assert.equal(page['#status'].textContent, 'Approved: Raj Two, Casual leave, 3 days. Marked 2 days. Skipped 1: already marked.');
  assert.match(page['#req-table tbody'].text(), /No requests are waiting/);
  assert.equal(globalThis.__rq.invalidated, 1);
});

test('R-10 rejecting leave changes nothing else: no dashboard refresh, and no_comp_off on approval keeps its own text', async () => {
  server.list = [];
  server.leaves = [leave()];
  await open();
  button('Reject Raj Two').click();
  await flush();
  assert.equal(page['#status'].textContent, 'Rejected: Raj Two, Casual leave, 3 days.');
  assert.equal(globalThis.__rq.invalidated, 0);
  server.leaves = [leave()];
  await open();
  server.fail = 'no_comp_off';
  button('Approve Raj Two').click();
  await flush();
  assert.match(page['#alert'].textContent, /not have enough comp-off/);
});

test('R-13 the kinds are in one list, newest request first, and an id used by two kinds does not mix them up', async () => {
  server.list = [req({ id: 1, created_at: '2026-12-14T05:00:00+00:00' })];
  server.leaves = [leave({ id: 1, created_at: '2026-12-16T05:00:00+00:00' })];
  server.ods = [od({ id: 1, full_name: 'Sia Three', created_at: '2026-12-15T05:00:00+00:00' })];
  await open();
  const names = page['#req-table tbody'].kids.map((r) => r.kids[0].text());
  assert.deepEqual(names, ['Raj Two', 'Sia Three', 'Eve One']);
  button('Approve Sia Three').click();
  await flush();
  assert.deepEqual(server.calls.filter(([c]) => c.startsWith('decide_')).map(([c]) => c), ['decide_od']);
});

test('R-14 the filter changed while a load was running: the list is loaded again for the value now chosen', async () => {
  const m = await import(`../js/requests.js?n=${n++}`);
  m.init();
  const lists = { pending: [req()], approved: [req({ id: 9, status: 'approved', full_name: 'Ann Approved' })] };
  let release;
  const first = new Promise((r) => (release = r));
  let slow = true;
  const base = globalThis.__rq.rpc;
  globalThis.__rq.rpc = async (name, args) => {
    if (name !== 'get_corrections') return base(name, args);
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
  assert.equal(server.calls.filter(([c]) => c === 'get_corrections').at(-1)[1].p_status, 'approved');
  assert.match(page['#req-table tbody'].text(), /Ann Approved/);
  assert.doesNotMatch(page['#req-table tbody'].text(), /Eve One/);
});

test('R-15 a double click on Approve decides once and reloads once', async () => {
  await open();
  const reads = () => server.calls.filter(([c]) => c === 'get_corrections').length;
  const before = reads();
  button('Approve').click();
  button('Approve').click();
  await flush();
  assert.equal(server.calls.filter(([c]) => c === 'decide_correction').length, 1);
  assert.equal(reads(), before + 1);
});

test('R-16 a waiting request this person cannot decide says "HR decides this one" when older than 7 days, "Not yours to decide" otherwise', async () => {
  server.list = [req({ can_decide: false, att_date: addDays(today(), -8) }), req({ id: 8, can_decide: false, att_date: addDays(today(), -7) })];
  await open();
  const rows = page['#req-table tbody'].kids.map((r) => r.text());
  assert.match(rows[0], /HR decides this one/);
  assert.match(rows[1], /Not yours to decide/);
});

test('R-17 a supervisor sees "HR decides this one" on a team member\'s request and "Waiting for HR" on their own (HR-only kinds)', async () => {
  STATE.me = { id: 'sup', role: 'supervisor' };
  try {
    server.list = [req({ can_decide: false, employee_id: 'e1' }), req({ id: 8, can_decide: false, employee_id: 'sup', full_name: 'Sue Sup' })];
    await open();
    const rows = page['#req-table tbody'].kids.map((r) => r.text());
    assert.match(rows[0], /HR decides this one/);
    assert.match(rows[1], /Waiting for HR/);
  } finally {
    STATE.me = { id: 'boss' };
  }
});

const od = (o = {}) => ({ id: 41, employee_id: 'e5', full_name: 'Omar Five', att_date: '2026-12-17', place: 'Site B, Hosur', reason: 'Pour supervision', status: 'pending', requested_by_name: 'Sam Supervisor', decided_by_name: null, created_at: '2026-12-16T05:00:00+00:00', can_decide: true, ...o });
const ot = (o = {}) => ({ id: 51, employee_id: 'e6', full_name: 'Lia Six', att_date: '2026-12-15', from: '18:00', to: '21:30', minutes: 210, note: 'Slab casting', status: 'pending', decided_by_name: null, created_at: '2026-12-16T06:00:00+00:00', can_decide: true, ...o });
const pm = (o = {}) => ({ id: 61, employee_id: 'e7', full_name: 'Pia Seven', att_date: '2026-12-17', from: '10:00', to: '11:30', minutes: 90, reason: 'Bank', status: 'pending', decided_by_name: null, created_at: '2026-12-16T07:00:00+00:00', can_decide: true, ...o });

test('R-18 on-duty, overtime and permission requests are listed with their own wording; overtime shows its note in the reason column', async () => {
  server.list = [];
  server.ods = [od()];
  server.ots = [ot()];
  server.perms = [pm()];
  await open();
  const rows = page['#req-table tbody'].kids.map((r) => r.text());
  assert.equal(rows.length, 3);
  assert.match(rows.find((r) => /Omar/.test(r)), /On duty at Site B, Hosur, asked by Sam Supervisor.*Pour supervision/);
  assert.match(rows.find((r) => /Lia/.test(r)), /Overtime 6:00 PM to 9:30 PM \(3 h 30 min\).*Slab casting/);
  assert.match(rows.find((r) => /Pia/.test(r)), /Permission 10:00 AM to 11:30 AM \(1 h 30 min\).*Bank/);
});

test('R-19 approving each new kind calls its own decide RPC; OD and permission tell the dashboard, overtime does not', async () => {
  server.list = [];
  for (const [list, rec, rpcName, stale] of [['ods', od(), 'decide_od', 1], ['ots', ot(), 'decide_overtime', 0], ['perms', pm(), 'decide_permission', 1]]) {
    server[list] = [rec];
    server.calls = [];
    globalThis.__rq.invalidated = 0;
    await open();
    button('Approve').click();
    await flush();
    assert.deepEqual(server.calls.find((c) => c[0] === rpcName), [rpcName, { p_id: rec.id, p_approve: true }]);
    assert.equal(globalThis.__rq.invalidated, stale, rpcName);
  }
});

test('R-20 a day that already has another mark (day_marked) is explained and the list reloads', async () => {
  server.list = [];
  server.ods = [od()];
  await open();
  server.fail = 'day_marked';
  button('Approve').click();
  await flush();
  assert.match(page['#alert'].textContent, /already has another mark/);
});

test('R-21 HR approving leave beyond the balance is asked first with the numbers; No sends nothing, Yes sends; within the balance there is no question', async () => {
  server.list = [];
  server.leaves = [leave({ days: 3 })];
  server.balance = [{ cl: { balance: 1 }, sl: { balance: 9 }, el: { eligible: false }, co: { balance: 0 } }];
  const asked = [];
  let answer = false;
  globalThis.confirm = (t) => (asked.push(t), answer);
  await open();
  button('Approve').click();
  await flush(); await flush();
  assert.deepEqual(server.calls.find((c) => c[0] === 'get_leave_balance'), ['get_leave_balance', { p_employee: 'e2' }]);
  assert.match(asked[0], /Raj Two has 1 casual leave left.*asks for 3.*Approve anyway\?/);
  assert.equal(server.calls.some((c) => c[0] === 'decide_leave'), false);
  answer = true;
  button('Approve').click();
  await flush(); await flush();
  assert.equal(server.calls.some((c) => c[0] === 'decide_leave'), true);
  // enough balance: no question
  server.leaves = [leave({ days: 1 })];
  asked.length = 0; server.calls = [];
  await open();
  button('Approve').click();
  await flush(); await flush();
  assert.equal(asked.length, 0);
  assert.equal(server.calls.some((c) => c[0] === 'decide_leave'), true);
});

test('R-22 a balance that cannot be read never blocks HR: leave is approved without a question', async () => {
  server.list = [];
  server.leaves = [leave({ days: 30 })];
  server.balance = null;
  const asked = [];
  globalThis.confirm = (t) => (asked.push(t), false);
  await open();
  button('Approve').click();
  await flush(); await flush();
  assert.equal(asked.length, 0);
  assert.equal(server.calls.some((c) => c[0] === 'decide_leave'), true);
});

const hw = (o = {}) => ({ id: 9, employee_id: 'e5', full_name: 'Eli Two', att_date: '2026-12-20', status: 'pending', reason: null, decided_by_name: null, decided_at: null, created_at: '2026-12-20T13:00:00Z', check_in: '2026-12-20T03:30:00Z', lunch_start: '2026-12-20T07:30:00Z', lunch_end: '2026-12-20T08:15:00Z', check_out: '2026-12-20T12:30:00Z', earns: true, can_decide: true, ...o });

test('R-23 holiday work: HR sees the person, the day, 12-hour times and hours worked; a supervisor never loads the kind', async () => {
  server.list = [];
  server.hws = [hw()];
  STATE.me.role = 'supervisor';
  await open();
  assert.equal(server.calls.some((c) => c[0] === 'get_holiday_work_requests'), false);
  STATE.me.role = 'hr';
  await open();
  assert.deepEqual(server.calls.find((c) => c[0] === 'get_holiday_work_requests')[1], { p_status: 'pending' });
  assert.match(page['#req-table tbody'].text(), /Eli Two.*20 Dec 2026.*Holiday work: in 9:00 AM, out 6:00 PM, worked 8 h 15 min/);
  assert.equal(button('Approve').attrs['aria-label'], 'Approve Eli Two, holiday work on 20 Dec 2026');
});

test('R-24 approving holiday work sends p_id, p_approve true and no reason, and tells the dashboard', async () => {
  server.list = [];
  server.hws = [hw()];
  STATE.me.role = 'hr';
  await open();
  button('Approve').click();
  await flush(); await flush();
  assert.deepEqual(server.calls.find((c) => c[0] === 'decide_holiday_work')[1], { p_id: 9, p_approve: true, p_reason: null });
  assert.equal(globalThis.__rq.invalidated, 1);
  assert.match(page['#status'].textContent, /^Approved: Eli Two, holiday work on 20 Dec 2026\.$/);
});

test('R-25 rejecting holiday work needs a reason: none, blank or cancelled sends nothing; a reason is sent trimmed', async () => {
  server.list = [];
  server.hws = [hw()];
  STATE.me.role = 'hr';
  await open();
  for (const answer of [null, '   ']) {
    globalThis.prompt = () => answer;
    button('Reject').click();
    await flush(); await flush();
  }
  assert.equal(server.calls.some((c) => c[0] === 'decide_holiday_work'), false);
  assert.match(page['#alert'].textContent, /reason/i);
  globalThis.prompt = () => '  Not on the roster ';
  button('Reject').click();
  await flush(); await flush();
  assert.deepEqual(server.calls.find((c) => c[0] === 'decide_holiday_work')[1], { p_id: 9, p_approve: false, p_reason: 'Not on the roster' });
  assert.equal(globalThis.__rq.invalidated, 0);
  delete globalThis.prompt;
});

test('R-26 holiday work that HR marked by hand reads "Marked by HR", with no buttons', async () => {
  server.list = [];
  server.hws = [hw({ status: 'closed', can_decide: false })];
  STATE.me.role = 'hr';
  await open();
  assert.match(page['#req-table tbody'].text(), /Marked by HR/);
  assert.equal(page['#req-table tbody'].all().filter((b) => b.tag === 'button').length, 0);
});

test('R-27 an overtime row shows the day\'s check-in and check-out in 12-hour form, "(automatic)" after the 6:00 PM check-out, so the approver sees them before deciding', async () => {
  server.list = [];
  server.perms = [];
  server.ods = [];
  server.ots = [ot({ check_in: '2026-12-15T03:30:00Z', check_out: '2026-12-15T12:30:00Z', auto_out: true }), ot({ id: 52, full_name: 'Mo Own', check_in: '2026-12-15T03:30:00Z', check_out: '2026-12-15T16:00:00Z', auto_out: false })];
  await open();
  const rows = page['#req-table tbody'].kids.map((r) => r.text());
  assert.match(rows.find((r) => /Lia/.test(r)), /Checked in 9:00 AM, out 6:00 PM \(automatic\)/);
  assert.match(rows.find((r) => /Mo Own/.test(r)), /Checked in 9:00 AM, out 9:30 PM(?! \(automatic\))/);
});

test('R-28 rejecting holiday work with an empty, blank or missing reason says "Type a reason to reject." and sends nothing; Cancel stays silent', async () => {
  server.list = [];
  server.hws = [hw()];
  STATE.me.role = 'hr';
  await open();
  for (const answer of ['', '   ', undefined]) {
    page['#alert'].textContent = '';
    globalThis.prompt = () => answer;
    button('Reject').click();
    await flush(); await flush();
    assert.equal(page['#alert'].textContent, 'Type a reason to reject.', JSON.stringify(answer));
  }
  page['#alert'].textContent = '';
  globalThis.prompt = () => null;
  button('Reject').click();
  await flush(); await flush();
  assert.equal(page['#alert'].textContent, '', 'Cancel does nothing');
  assert.equal(server.calls.some((c) => c[0] === 'decide_holiday_work'), false);
  delete globalThis.prompt;
});

// Spec N7 on this screen: wherever HR sees a check-in time, the saved position follows it.
const POS = { in_lat: 12.9716, in_lng: 77.5946, in_accuracy_m: 12.3 };
const links = () => page['#req-table tbody'].all().filter((x) => x.tag === 'a');

test('RP-01 a holiday-work row and an overtime row that show a check-in time also show "View on Google Maps" and "±N m", named for the person and the day', async () => {
  server.list = [];
  server.hws = [hw(POS)];
  server.ots = [ot({ check_in: '2026-12-15T03:30:00Z', check_out: '2026-12-15T12:30:00Z', ...POS })];
  STATE.me.role = 'hr';
  await open();
  const [a, b] = links();
  assert.equal(links().length, 2);
  assert.equal(a.href, 'https://www.google.com/maps/search/?api=1&query=12.9716,77.5946');
  assert.equal(a.target, '_blank');
  assert.equal(a.rel, 'noopener noreferrer');
  const names = links().map((l) => l.attrs['aria-label']).sort();
  assert.deepEqual(names, ['View on Google Maps: Eli Two, 20 Dec 2026 (opens in a new tab)', 'View on Google Maps: Lia Six, 15 Dec 2026 (opens in a new tab)']);
  assert.ok(b);
  assert.equal(a.textContent, 'View on Google Maps');
  assert.match(page['#req-table tbody'].text(), /Holiday work: in 9:00 AM.* ±13 m/);
});

test('RP-02 no position fields, no link; and a row that shows no check-in time never gets one', async () => {
  server.list = [req(POS)];
  server.leaves = [leave(POS)];
  server.ods = [od(POS)];
  server.perms = [];
  server.hws = [hw()];
  server.ots = [ot({ check_in: '2026-12-15T03:30:00Z' })];
  STATE.me.role = 'hr';
  await open();
  assert.equal(links().length, 0, 'a time fix, leave and on-duty row show no check-in time, so no position');
});

// ---------- Spec R2: only HR decides an OD; every OD list shows its times ----------
test('R-R2a a supervisor gets no Approve or Reject on an OD (even if the server said can_decide), and the row says HR decides; HR still does', async () => {
  server.list = [];
  server.ods = [od({ can_decide: true, from: '10:00', to: '16:00' })];
  STATE.me = { id: 'sup', role: 'supervisor' };
  try {
    await open();
    assert.equal(page['#req-table tbody'].kids[0].all().filter((b) => b.tag === 'button').length, 0);
    assert.match(page['#req-table tbody'].kids[0].text(), /HR decides this one/);
    STATE.me = { id: 'hr1', role: 'hr' };
    await open();
    assert.equal(page['#req-table tbody'].kids[0].all().filter((b) => b.tag === 'button').length, 2);
  } finally {
    STATE.me = { id: 'boss' };
  }
});

test('R-R2b the approvals list shows the OD times, and an old OD without times still reads as before', async () => {
  server.list = [];
  server.ods = [od({ id: 1, from: '10:00', to: '16:00' }), od({ id: 2, full_name: 'Old Request' })];
  await open();
  const rows = page['#req-table tbody'].kids.map((r) => r.text());
  assert.match(rows.find((r) => /Omar/.test(r)), /On duty at Site B, Hosur, 10:00 AM to 4:00 PM, asked by Sam Supervisor/);
  assert.match(rows.find((r) => /Old Request/.test(r)), /On duty at Site B, Hosur, asked by/);
});
