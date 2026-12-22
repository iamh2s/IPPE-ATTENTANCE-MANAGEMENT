// The Mark attendance screen (js/mark.js) on a Sunday, a company holiday and a normal day, driven in Node with a fake page and a fake server.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { today, addDays } from '../js/dom.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/mark.js')) {
        const stub = { './api.js': 'export const rpc = (...a) => globalThis.__mk.rpc(...a); export const state = globalThis.__mk.state;', './dashboard.js': 'export const invalidate = () => {};', './session.js': 'export const ending = false;' }[s];
        if (stub) return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
      }
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.fns = {}; this.textContent = ''; this.value = ''; this.hidden = false; this.disabled = false; this.readOnly = false; this.dataset = {}; this.max = 0; this.min = ''; this.parent = null;
    this.classList = { toggle: () => {}, add: () => {}, remove: () => {} }; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { this.fns[t] = f; }
  click() { this.fns.click?.(); }
  focus() {}
  append(...k) { for (const c of k) if (typeof c !== 'string') c.parent = this; this.kids.push(...k); }
  replaceChildren(...k) { this.kids = []; this.append(...k); }
  closest(t) { for (let n = this; n; n = n.parent) if (n.tag === t) return n; return null; }
  get options() { return this.kids; }
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
}

const IDS = ['#sec-mark', '#mark-date', '#mark-filters', '#mark-dept', '#mark-q', '#mark-list', '#mark-allp', '#mark-save', '#mark-day', '#mark-hint', '#mark-summary', '#mark-unsaved', '#mark-progress-text', '#mark-progress', '#mark-fams', '#mark-count', '#alert', '#status'];
const CODES = ['P', 'A', 'OD', 'HOL', 'CL'].map((code) => ({ code, label: code, active: true, present_value: code === 'P' ? 1 : 0 }));
const STATE = { me: { id: 'boss', role: 'hr' } };
let page, server, n = 0;
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const T = today();
const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const lastSunday = (from) => { let d = from; while (dow(d) !== 0) d = addDays(d, -1); return d; };
const nextSunday = (from) => { let d = addDays(from, 1); while (dow(d) !== 0) d = addDays(d, 1); return d; };
const workday = (from) => { let d = from; while (dow(d) === 0) d = addDays(d, -1); return d; };

beforeEach(() => {
  page = Object.fromEntries(IDS.map((s) => [s, new N()]));
  globalThis.document = { querySelector: (s) => page[s], createElement: (t) => new N(t), activeElement: null };
  globalThis.addEventListener = () => {};
  globalThis.confirm = () => true;
  server = { calls: [], recs: [] };
  Object.assign(STATE, {
    me: { id: 'boss', role: 'hr' },
    codes: CODES,
    codeOf: new Map(CODES.map((c) => [c.code, c])),
    holidays: new Set(),
    holidayNames: new Map(),
    profiles: [
      { id: 'a', full_name: 'Asha One', emp_code: 'E1', department: 'Stores', active: true, supervisor_id: 'sup', wfh_eligible: false },
      { id: 'b', full_name: 'Ravi Two', emp_code: 'E2', department: 'Stores', active: true, supervisor_id: 'sup', wfh_eligible: false },
    ],
  });
  globalThis.__mk = { state: STATE, rpc: async (name, args) => { server.calls.push([name, args]); return name === 'get_attendance' ? structuredClone(server.recs) : { saved: 1, deleted: 0 }; } };
});

// the screen, opened on a date
async function open(date, role = 'hr') {
  STATE.me = { id: role === 'hr' ? 'boss' : 'sup', role };
  const m = await import(`../js/mark.js?n=${n++}`);
  m.init();
  page['#mark-date'].value = date;
  await m.show();
  await flush();
  return m;
}
const selects = () => page['#mark-list'].kids.map((li) => li.kids.find((k) => k.tag === 'select'));
const HINT = 'Sundays and company holidays are marked HOL automatically after midnight. Change a person only if they worked; their holiday-work request then closes.';

test('MK-01 HR on a Sunday: blank rows stay "Not marked" (no HOL prefill), so nothing is unsaved and nothing can be saved by accident', async () => {
  await open(nextSunday(T));
  assert.deepEqual(selects().map((s) => s.value), ['', '']);
  assert.equal(page['#mark-unsaved'].textContent, 'All saved');
  assert.equal(page['#mark-save'].getAttribute('aria-disabled'), 'true');
  page['#mark-save'].click();
  await flush();
  assert.equal(server.calls.some(([c]) => c === 'save_day'), false);
});

test('MK-02 HR on a company holiday: same, and the hint is the owner\'s sentence', async () => {
  const d = workday(addDays(T, 3));
  STATE.holidays = new Set([d]);
  STATE.holidayNames = new Map([[d, 'Pongal']]);
  await open(d);
  assert.deepEqual(selects().map((s) => s.value), ['', '']);
  assert.equal(page['#mark-hint'].textContent, HINT);
});

test('MK-03 Mark all P is hidden for HR on a Sunday or holiday and pressing it changes nothing', async () => {
  await open(nextSunday(T));
  assert.equal(page['#mark-allp'].hidden, true);
  page['#mark-allp'].click();
  assert.deepEqual(selects().map((s) => s.value), ['', ''], 'one click must never give everyone comp-off');
});

test('MK-04 a saved HOL stays shown, and HR changing one person sends only that row', async () => {
  const d = nextSunday(T);
  server.recs = [{ employee_id: 'a', att_date: d, status: 'HOL', note: 'Marked automatically: Sunday or company holiday' }];
  await open(d);
  assert.deepEqual(selects().map((s) => s.value), ['HOL', '']);
  const sel = selects()[1];
  sel.value = 'P';
  page['#mark-list'].fns.input({ target: sel });
  page['#mark-save'].click();
  await flush();
  const sent = server.calls.find(([c]) => c === 'save_day')[1];
  assert.deepEqual(sent.p_rows, [{ employee_id: 'b', status: 'P', note: null }]);
});

test('MK-05 a normal day keeps Mark all P (blank rows only) and has no holiday hint', async () => {
  await open(workday(T));
  assert.equal(page['#mark-allp'].hidden, false);
  assert.equal(page['#mark-hint'].textContent, '');
  page['#mark-allp'].click();
  assert.deepEqual(selects().map((s) => s.value), ['P', 'P']);
});

test('MK-06 a supervisor on a Sunday: rows read-only, Mark all P hidden, the read-only hint', async () => {
  await open(lastSunday(T), 'supervisor');
  assert.equal(page['#mark-allp'].hidden, true);
  assert.deepEqual(selects().map((s) => s.disabled), [true, true]);
  assert.match(page['#mark-hint'].textContent, /read-only/);
});

test('MK-07 HR\'s own row is not in the grid (the server refuses the caller\'s own row, so one would fail the whole save); another HR is', async () => {
  const hr = (id, name) => ({ id, full_name: name, emp_code: id, department: 'Office', active: true, supervisor_id: null, wfh_eligible: false, role: 'hr' });
  STATE.profiles.push(hr('boss', 'Hema Boss'), hr('hr2', 'Hari Two'));
  await open(workday(T));
  assert.equal(selects().length, 3, 'Asha, Ravi and the other HR');
  page['#mark-allp'].click();
  page['#mark-save'].click();
  await flush();
  const saved = server.calls.find((c) => c[0] === 'save_day');
  assert.ok(saved, 'save_day was called');
  assert.equal(JSON.stringify(saved[1]).includes('boss'), false, 'the caller\'s own id is not in the batch');
});
