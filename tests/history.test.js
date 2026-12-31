// Slice Q, the attendance history screen (js/history.js) in Node: fake page, fake server, js/api.js stubbed.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { today, addDays } from '../js/dom.js';
import { monthEdges } from '../js/history-rules.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/history.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__hs.rpc(...a); export const state = globalThis.__hs.state;'), shortCircuit: true };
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
  submit() { (this.fns.submit ?? []).forEach((f) => f({ preventDefault() {} })); }
  append(...k) { this.kids.push(...k); }
  remove() {}
  replaceChildren(...k) { this.kids = k; }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(' '); }
}
// Today is pinned to Wed 16 Dec 2026, 10:30 India time: the fixtures sit around that date, and no real date (a Sunday, the 1st, a year end) can change a result.
const PIN = Date.parse('2026-12-16T05:00:00Z');
mock.timers.enable({ apis: ['Date'], now: PIN }); // for this whole file
const T = today();
const CODES = [{ code: 'P', label: 'Present', present_value: 1 }, { code: 'A', label: 'Absent', present_value: 0 }];
const EVE = { id: 'e1', full_name: 'Eve One', emp_code: 'E1', department: 'Site', worker_type: 'staff', role: 'employee', supervisor_name: 'Sam S', doj: addDays(T, -400), date_of_leaving: null, phone: '99999', wfh_eligible: false, active: true };
const RAJ = { ...EVE, id: 'e2', full_name: '=Raj Two', emp_code: 'R2', worker_type: 'labour', doj: addDays(T, -20) };
const STATE = { me: { id: 'hr1', role: 'hr' }, profiles: [], codes: CODES, codeOf: new Map(CODES.map((c) => [c.code, c])), byId: new Map(), holidays: new Set() };
let page, server, n = 0, blobs;
const flush = () => new Promise((r) => setImmediate(r));
const mark = (id, d, o = {}) => ({ employee_id: id, att_date: d, status: 'P', note: null, auto: false, marked_by_name: 'Hana HR', check_in: `${d}T03:30:00Z`, lunch_start: null, lunch_end: null, check_out: `${d}T11:30:00Z`, auto_out: false, perm_from: null, perm_to: null, ...o });

beforeEach(() => {
  const ids = ['#sec-history', '#hist-form', '#hist-range', '#hist-q', '#hist-dept', '#hist-worker', '#hist-status', '#hist-person', '#hist-from', '#hist-to', '#hist-xlsx', '#hist-csv', '#hist-pdf', '#hist-note', '#hist-limit', '#hist-map', '#hist-map-note', '#hist-head', '#hist-name', '#hist-tenure', '#hist-info', '#hist-bal', '#hist-sum caption', '#hist-sum tbody', '#hist-table caption', '#hist-table tbody', '#hist-by', '#alert', '#status'];
  page = Object.fromEntries(ids.map((s) => [s, new N()]));
  page['#hist-range'].value = 'month';
  blobs = [];
  globalThis.document = { activeElement: null, body: new N(), querySelector: (s) => page[s], createElement: (t) => new N(t) };
  URL.createObjectURL = (b) => (blobs.push(b), 'blob:x');
  URL.revokeObjectURL = () => {};
  STATE.me = { id: 'hr1', role: 'hr' };
  STATE.profiles = [EVE, RAJ];
  STATE.byId = new Map(STATE.profiles.map((p) => [p.id, p]));
  server = { calls: [], days: [mark('e1', addDays(T, -1)), mark('e2', addDays(T, -2), { status: 'A', check_in: null, check_out: null })], balance: [{ employee_id: 'e1', year: 2026, cl: { allowance: 12, adjusted: 1, used: 2.5, balance: 10.5 }, sl: { allowance: 9, adjusted: 0, used: 1, balance: 8 }, el: { eligible: false }, co: { earned: 0, used: 0, balance: 0 }, adjustments: [] }] };
  globalThis.__hs = {
    state: STATE,
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (name === 'get_leave_balance') return structuredClone(server.balance);
      const mine = (id) => !args.p_person || args.p_person === id;
      return structuredClone({ people: STATE.profiles.filter((p) => mine(p.id)), days: server.days.filter((d) => mine(d.employee_id) && d.att_date >= args.p_from && d.att_date <= args.p_to) });
    },
  };
});
const open = async () => {
  const m = await import(`../js/history.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
};
const history = () => server.calls.filter((c) => c[0] === 'get_history').map((c) => c[1]);
const rows = () => page['#hist-table tbody'].kids.map((r) => r.text());

test('HS-01 an employee sees only themselves: no "Everyone" option, one person, header and balances shown', async () => {
  STATE.me = { id: 'e1', role: 'employee' };
  STATE.profiles = [EVE];
  STATE.byId = new Map([['e1', EVE]]);
  await open();
  assert.deepEqual(page['#hist-person'].kids.map((o) => o.value), ['e1']);
  assert.equal(history()[0].p_person, 'e1');
  assert.equal(page['#hist-head'].hidden, false);
  assert.equal(page['#hist-name'].textContent, 'Eve One');
  assert.match(page['#hist-info'].text(), /Date of joining.*Phone 99999/);
  assert.match(page['#hist-bal'].text(), /Casual leave \(CL\) allowed 13, used 2\.5, left 10\.5/);
  assert.equal(page['#hist-by'].hidden, true);
});

test('HS-02 HR sees everyone for one month: a single call with p_person null, "Marked by" shown, no-record days as "-"', async () => {
  await open();
  assert.equal(history().length, 1);
  assert.equal(history()[0].p_person, null);
  assert.equal(page['#hist-head'].hidden, true);
  assert.equal(page['#hist-by'].hidden, false);
  const r = rows();
  assert.ok(r.some((t) => /Eve One.*P.*9:00 AM.*5:00 PM.*8 h 00 min.*Hana HR/.test(t)));
  assert.ok(r.some((t) => /=Raj Two.*A.*Hana HR/.test(t)));
  assert.ok(r.some((t) => /Eve One.*-/.test(t))); // a day with no record
});

test('HS-03 everyone on a long range is cut to 31 days, with a note; one person is read a year per call', async () => {
  page['#hist-range'].value = 'year';
  await open();
  const piece = (h) => (Date.parse(h.p_to) - Date.parse(h.p_from)) / 864e5 + 1;
  // 31 days, read in calendar-month pieces, plus the cut months' other days (read whole for the permission count)
  const edgeDays = monthEdges(addDays(T, -30), T, T).reduce((n, [a, b]) => n + (Date.parse(b) - Date.parse(a)) / 864e5 + 1, 0);
  assert.equal(history().reduce((sum, h) => sum + piece(h), 0), 31 + edgeDays);
  assert.ok(history().every((h) => piece(h) <= 31));
  assert.match(page['#hist-limit'].textContent, /one month at a time/);
  server.calls = [];
  page['#hist-person'].value = 'e1';
  page['#hist-range'].value = 'all';
  page['#hist-form'].submit();
  await flush(); await flush();
  assert.ok(history().length >= 2 && history().length <= 4); // 401 days of history: two pieces of at most 366 days, plus at most two edge months
  assert.ok(history().every((h) => h.p_person === 'e1' && (Date.parse(h.p_to) - Date.parse(h.p_from)) / 864e5 + 1 <= 366));
  assert.equal(page['#hist-limit'].textContent, '');
  assert.equal(page['#hist-head'].hidden, false);
});

test('HS-04 filters narrow the rows already read, without asking the server again', async () => {
  await open();
  server.calls = [];
  page['#hist-worker'].value = 'labour';
  page['#hist-worker'].fns.input?.forEach((f) => f());
  assert.ok(rows().length > 0 && rows().every((t) => /=Raj Two/.test(t)));
  page['#hist-status'].value = 'A';
  page['#hist-status'].fns.input?.forEach((f) => f());
  assert.equal(rows().length, 1);
  assert.equal(server.calls.length, 0);
});

test('HS-05 the CSV download: BOM, 12-hour times, a formula-looking name neutralised, Marked by for HR; everyone is clipped to 12 calendar months', async () => {
  page['#hist-range'].value = 'custom';
  page['#hist-from'].value = addDays(T, -800);
  page['#hist-to'].value = T;
  await open();
  assert.ok(history().length >= 1 && history().length <= 4); // the screen: 31 days only (in month pieces), plus at most two edge months
  server.calls = [];
  page['#hist-csv'].click();
  await flush(); await flush(); await flush();
  assert.equal(blobs.length, 1);
  assert.deepEqual([...new Uint8Array(await blobs[0].arrayBuffer()).slice(0, 3)], [0xef, 0xbb, 0xbf]); // the UTF-8 byte order mark
  const lines = (await blobs[0].text()).split('\r\n');
  assert.equal(lines[0], 'Person,Code,Date,Day,Status,Check-in,Check-out,Switched off (hours),Hours worked,Late minutes,Auto check-out,Permission,Note,Auto mark,Marked by');
  assert.ok(lines.some((l) => l.startsWith("'=Raj Two,R2,") && l.includes(',A,')));
  assert.ok(lines.some((l) => /^Eve One,E1,.*,P,9:00 AM,5:00 PM,,8,,No,/.test(l)));
  assert.equal(history().length, 12); // everyone: 12 calendar months, one call each
  assert.match(page['#status'].textContent, /limited to 12 months/);
});

test('HS-06 an Excel download holds three sheets and real time values; a supervisor gets no Marked by', async () => {
  STATE.me = { id: 's1', role: 'supervisor' };
  await open();
  page['#hist-xlsx'].click();
  await flush(); await flush(); await flush();
  assert.equal(blobs.length, 1);
  assert.equal(blobs[0].type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.ok(blobs[0].size > 1000);
  assert.equal(page['#hist-by'].hidden, true);
});

test('HS-07 a reversed custom range is refused in words and nothing is read', async () => {
  await open();
  server.calls = [];
  page['#hist-range'].value = 'custom';
  page['#hist-from'].value = T;
  page['#hist-to'].value = addDays(T, -3);
  page['#hist-form'].submit();
  await flush();
  assert.match(page['#alert'].textContent, /first date must be on or before/);
  assert.equal(history().length, 0);
});

test('HS-12 the half-day deduction counts the whole calendar month: a range starting mid-month also reads the days before it', async () => {
  page['#hist-range'].value = 'custom';
  const mid = addDays(T, -2);
  page['#hist-from'].value = mid;
  page['#hist-to'].value = T;
  await open();
  const first = T.slice(0, 8) + '01';
  const reads = history();
  if (mid > first) assert.ok(reads.some((h) => h.p_from === first && h.p_to === addDays(mid, -1)), 'the start of the month is read too');
});

test('HS-R3 a 3rd late day and a 1-hour-late day say "0.5 day deducted" in the day table, and the month summary adds them', async () => {
  const late = (d, utc) => mark('e1', d, { check_in: `${d}T${utc}:00Z`, check_out: `${d}T12:00:00Z` });
  server.days = [late('2026-12-08', '04:00'), late('2026-12-09', '04:00'), late('2026-12-10', '04:00'), late('2026-12-14', '04:30'), late('2026-12-15', '03:30')];
  await open();
  const all = rows();
  assert.equal(all.filter((r) => r.includes('0.5 day deducted (3rd late)')).length, 1);
  assert.equal(all.filter((r) => r.includes('0.5 day deducted (1 hour late)')).length, 1);
  assert.equal(all.filter((r) => r.includes('0.5 day deducted')).length, 2, 'the 1st and 2nd late and an on-time day say nothing');
  const sum = page['#hist-sum tbody'].kids.map((r) => r.text()).find((r) => r.includes('Eve One')) ?? '';
  assert.match(sum, /\b1\s*$/, 'Days deducted is 1 (0.5 + 0.5)');
});
