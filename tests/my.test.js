// My attendance (js/my.js) driven in Node: a fake page that makes any selector, a fake server, js/api.js stubbed by a loader hook.
// Also dom.today() (the India date) and the reason rules of the Fix form.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fixProblem } from '../js/corrections.js';
import { today, addDays } from '../js/dom.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const state = globalThis.__my.state; export const rpc = (...a) => globalThis.__my.rpc(...a);'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.ev = {}; this.textContent = ''; this.value = ''; this.dataset = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { this.ev[t] = f; }
  click() { this.ev.click?.(); }
  remove() {}
  focus() {}
  scrollIntoView() {}
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
}

let page, server, n = 0;
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const TODAY = today();
const YM = TODAY.slice(0, 7);

beforeEach(() => {
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  globalThis.document = { querySelector: (s) => page[s], createElement: (t) => new N(t), body: new N('body') };
  server = { fail: {}, calls: [], hw: [] };
  delete (globalThis.__myState ??= {}).holidays; // one state object for every test: the api stub keeps the first one it sees
  globalThis.__my = {
    state: Object.assign(globalThis.__myState, { me: { id: 'u1', full_name: 'Asha K', emp_code: 'E1' }, codes: [{ code: 'P', label: 'Present', present_value: 1, active: true }], codeOf: new Map([['P', { code: 'P', label: 'Present', present_value: 1 }]]) }),
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (server.fail[name]) throw Object.assign(new Error(name), { code: server.fail[name] });
      if (name === 'get_attendance') return server.marks ?? [{ employee_id: 'u1', att_date: `${YM}-02`, status: 'P' }];
      if (name === 'get_comp_off') return [{ balance: 0 }];
      if (name === 'get_holiday_work_requests') return structuredClone(server.hw);
      if (name === 'get_checkins') return server.checkins ?? [{ employee_id: 'u1', att_date: `${YM}-02`, check_in: `${YM}-02T03:30:00Z`, check_out: `${YM}-02T11:30:00Z` }]; // 8 h
      return [];
    },
  };
});
afterEach(() => mock.timers.reset());

const open = async () => {
  const m = await import(`../js/my.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
  return m;
};
const submitFix = async (o = {}) => {
  page['#fix-date'].value = addDays(TODAY, -1);
  page['#fix-field'].value = 'check_in';
  page['#fix-time'].value = '09:05';
  page['#fix-reason'].value = 'Phone died';
  Object.assign(page, {});
  for (const [k, v] of Object.entries(o)) page[k].value = v;
  await page['#fix-form'].ev.submit({ preventDefault() {} });
  await flush();
};

test('D-01 today() is the India date: 20:00 UTC on 16 Dec is already 17 Dec in India, with the device set to UTC', () => {
  process.env.TZ = 'UTC';
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-16T20:00:00Z') });
  assert.equal(today(), '2026-12-17');
});

test('M-01 the fix-date limits are set again every time the page shows (a tab left open past midnight)', async () => {
  const m = await open();
  assert.equal(page['#fix-date'].max, TODAY);
  assert.equal(page['#fix-date'].min, addDays(TODAY, -31));
  page['#fix-date'].max = 'old';
  page['#fix-date'].min = 'old';
  await m.show();
  assert.equal(page['#fix-date'].max, TODAY);
  assert.equal(page['#fix-date'].min, addDays(TODAY, -31));
});

test('M-02 My requests asks the server for only my own requests', async () => {
  await open();
  assert.deepEqual(server.calls.find(([c]) => c === 'get_corrections')[1], { p_status: 'all', p_mine: true });
});

test('M-03 the Fix form says duplicate and invalid_input in its own words', async () => {
  await open();
  server.fail.request_correction = 'duplicate';
  await submitFix();
  assert.equal(page['#alert'].textContent, 'You already asked to fix this time on this day. Wait for the decision.');
  server.fail.request_correction = 'invalid_input';
  await submitFix();
  assert.match(page['#alert'].textContent, /plain text, 1 to 300 characters/);
});

test('M-04 the reason field is limited to 300 characters in the page', async () => {
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /<input id="fix-reason"[^>]*maxlength="300"/);
});

test('M-05 the CSV from My attendance includes Hours worked and Late days with this month\'s check-in hours', async () => {
  let blob;
  URL.createObjectURL = (b) => ((blob = b), 'blob:x');
  URL.revokeObjectURL = () => {};
  await open();
  page['#my-csv'].click();
  await flush();
  const text = await blob.text();
  const [head, row] = text.replace('\uFEFF', '').split('\n');
  const cols = head.split(',');
  assert.ok(cols.includes('Hours worked') && cols.includes('Late days'));
  assert.equal(row.split(',')[cols.indexOf('Hours worked')], '8');
});

test('M-06 plain-text samples from inside every refused range are refused; Tamil and emoji pass', () => {
  const ok = { date: addDays(TODAY, -1), field: 'check_in', time: '09:05', today: TODAY };
  const refused = ['\u0001', '\u001F', '\u007F', '\u0085', '\u009F', '\u200B', '\u200F', '\u202A', '\u202C', '\u202E', '\u2060', '\u2062', '\u2064', '\u2066', '\u2067', '\u2069', '\uFEFF'];
  for (const ch of refused) assert.match(fixProblem({ ...ok, reason: `a${ch}b` }), /plain text/, `U+${ch.codePointAt(0).toString(16)}`);
  for (const good of ['\u00A0', '\u2065', '\u200A', '\u2070', 'வணக்கம்', 'ok 👍']) assert.equal(fixProblem({ ...ok, reason: `a${good}b` }), '', good);
});

const textOf = (n) => (typeof n === 'string' ? n : (n.textContent ?? '') + (n.kids ?? []).map(textOf).join(' '));

test('M-10 the day of a holiday-work request shows its status in My attendance: waiting, approved with or without comp-off, not approved with the reason', async () => {
  const w = (day, o) => ({ id: day, employee_id: 'u1', att_date: `${YM}-${String(day).padStart(2, '0')}`, status: 'pending', reason: null, earns: true, ...o });
  server.hw = [w(3), w(4, { status: 'approved' }), w(5, { status: 'approved', earns: false }), w(6, { status: 'rejected', reason: 'Not on the roster' }), w(7, { employee_id: 'other' })];
  await open();
  const rows = page['#my-table tbody'].kids.map(textOf);
  assert.match(rows[2], /Waiting for HR/);
  assert.match(rows[3], /Approved: comp-off added/);
  assert.match(rows[4], /Holiday work: Approved\s*$|Holiday work: Approved\b(?!:)/);
  assert.match(rows[5], /Not approved: Not on the roster/);
  assert.doesNotMatch(rows[6], /Holiday work/, "someone else's request is never shown (HR is sent everyone's)");
});

test('M-11 a failed holiday-work read leaves the month view working', async () => {
  server.fail.get_holiday_work_requests = 'x';
  await open();
  assert.equal(page['#my-table tbody'].kids.length > 20, true);
});

test('M-12 "(late)" shows on a normal day and not on a Sunday or company holiday', async () => {
  const sunday = ['03', '04', '05', '06', '07', '08', '09'].find((d) => new Date(`${YM}-${d}T00:00:00Z`).getUTCDay() === 0);
  const workday = ['03', '04', '05', '06', '07', '08', '09'].find((d) => d !== sunday);
  const late = (d) => ({ employee_id: 'u1', att_date: `${YM}-${d}`, check_in: `${YM}-${d}T04:30:00Z`, check_out: `${YM}-${d}T12:30:00Z` }); // 10:00 AM
  server.checkins = [late('02'), late(sunday), late(workday)];
  globalThis.__myState.holidays = new Set([`${YM}-02`]);
  await open();
  const rows = page['#my-table tbody'].kids.map(textOf);
  assert.doesNotMatch(rows[1], /\(late\)/, 'a company holiday');
  assert.doesNotMatch(rows[Number(sunday) - 1], /\(late\)/, 'a Sunday');
  assert.match(rows[Number(workday) - 1], /10:00 AM\s+\(late\)/, 'a normal day');
});

test('M-13 a saved position shows "View on Google Maps" and "±N m" on its own line under the check-in time, never glued to "(late)"; nothing without one', async () => {
  const workday = ['03', '04', '05', '06', '07', '08', '09'].find((d) => new Date(`${YM}-${d}T00:00:00Z`).getUTCDay() !== 0);
  const inAt = (d, o = {}) => ({ employee_id: 'u1', att_date: `${YM}-${d}`, check_in: `${YM}-${d}T04:30:00Z`, check_out: `${YM}-${d}T12:30:00Z`, ...o }); // 10:00 AM, late
  server.checkins = [inAt(workday, { in_lat: 12.9716, in_lng: 77.5946, in_accuracy_m: 12.3 })];
  globalThis.__myState.holidays = new Set();
  await open();
  const tds = page['#my-table tbody'].kids[Number(workday) - 1].kids;
  const checkInCell = tds[3];
  const parentOfLink = (node) => node.kids.flatMap((k) => (typeof k === 'string' ? [] : k.tag === 'a' ? [node] : parentOfLink(k)));
  const [wrapper] = parentOfLink(checkInCell);
  assert.equal(wrapper.tag, 'span');
  assert.equal(wrapper.attrs.class, 'block', 'its own line: the link is not run into "(late)"');
  assert.equal(wrapper.kids[0].href, 'https://www.google.com/maps/search/?api=1&query=12.9716,77.5946');
  assert.equal(wrapper.kids[0].attrs['aria-label'].startsWith('View on Google Maps: '), true);
  assert.equal(wrapper.kids[1], ' ±13 m');
  assert.match(textOf(checkInCell), /10:00 AM\s+\(late\)/);
  server.checkins = [inAt(workday)];
  await open();
  assert.deepEqual(parentOfLink(page['#my-table tbody'].kids[Number(workday) - 1].kids[3]), [], 'no position, no link');
});

// ---- F1 fix: the day table says the late deduction by the same rule as payroll: not on a PERM or HL day ----
test('M-F1 My attendance says 0.5 day deducted on a 1-hour-late day and on a 3rd late, and nothing on a PERM day', async () => {
  const wd = [...Array(28)].map((_, i) => `${YM}-${String(i + 1).padStart(2, '0')}`).filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0);
  const [a, b, c, d] = wd; // four working days
  const ck = (day, utc) => ({ employee_id: 'u1', att_date: day, check_in: `${day}T${utc}:00Z`, check_out: `${day}T12:00:00Z` });
  server.checkins = [ck(a, '04:00'), ck(b, '04:00'), ck(c, '04:00'), ck(d, '05:00')]; // 9:30 x3 (late), then 10:30 (1 hour late)
  server.marks = [{ employee_id: 'u1', att_date: d, status: 'PERM' }];
  await open();
  const row = (day) => page['#my-table tbody'].kids.map(textOf)[Number(day.slice(8)) - 1];
  assert.match(row(c), /0\.5 day deducted \(3rd late\)/);
  assert.doesNotMatch(row(a) + row(b), /deducted/);
  assert.doesNotMatch(row(d), /deducted/, 'a PERM day costs no late deduction');
  server.marks = [];
  await open();
  assert.match(row(d), /0\.5 day deducted \(1 hour late\)/);
});
