// The Leave balances screen (js/balances.js) in Node: fake page, fake server, js/api.js stubbed.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/balances.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__bl.rpc(...a); export const state = globalThis.__bl.state; export const label = (id) => globalThis.__bl.state.byId.get(id)?.full_name ?? id;'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.fns = {}; this.textContent = ''; this.value = ''; this.dataset = {}; this.hidden = false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  click() { (this.fns.click ?? []).forEach((f) => f()); }
  submit() { (this.fns.submit ?? []).forEach((f) => f({ preventDefault() {} })); }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(' '); }
}
const PEOPLE = [{ id: 'hr1', full_name: 'Hana HR', emp_code: 'H1', active: true }, { id: 'e1', full_name: 'Eve One', emp_code: 'E1', active: true }, { id: 'e2', full_name: 'Old Gone', emp_code: 'E2', active: false }];
const STATE = { me: { id: 'hr1', role: 'hr' }, profiles: PEOPLE, byId: new Map(PEOPLE.map((p) => [p.id, p])) };
let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const row = (o = {}) => ({ employee_id: 'e1', full_name: 'Eve One', year: 2026, cl: { used: 2.5, balance: 10.5 }, sl: { used: 1, balance: 8 }, el: { eligible: false, unlocks_on: null, used: 0, balance: 0 }, co: { used: 0, balance: 1 }, adjustments: [{ code: 'CL', days: 1, reason: 'Joining month', created_by_name: 'Hana HR' }], ...o });

beforeEach(() => {
  page = Object.fromEntries(['#sec-balances', '#bal-form', '#bal-person', '#bal-code', '#bal-days', '#bal-reason', '#bal-joiner', '#bal-q', '#bal-csv', '#bal-count', '#bal-table tbody', '#alert', '#status'].map((s) => [s, new N()]));
  page['#bal-q'].value = '';
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  STATE.me = { id: 'hr1', role: 'hr' };
  server = { rows: [row()], calls: [], fail: null };
  globalThis.__bl = { state: STATE, rpc: async (name, args) => { server.calls.push([name, args]); if (name === 'get_leave_balance') return structuredClone(server.rows); if (server.fail) throw Object.assign(new Error(server.fail), { code: server.fail }); return {}; } };
});
const open = async () => { const m = await import(`../js/balances.js?n=${n++}`); m.init(); await m.show(); await flush(); };
const adjusts = () => server.calls.filter((c) => c[0] === 'adjust_leave').map((c) => c[1]);
const set = (o) => { for (const [k, v] of Object.entries(o)) page[k].value = v; };

test('BS-01 the table shows each person with used and left, "Not eligible" where there is no EL, and the adjustments', async () => {
  await open();
  assert.deepEqual(server.calls[0], ['get_leave_balance', { p_employee: null }]);
  const t = page['#bal-table tbody'].text();
  assert.match(t, /Eve One.*2\.5 used, 10\.5 left.*1 used, 8 left.*Not eligible.*0 used, 1 left.*CL \+1: Joining month \(Hana HR\)/);
  assert.match(page['#bal-count'].textContent, /1 of 1 people, 2026/);
});

test('BS-02 HR sees the form with active people other than themselves; a supervisor gets no form', async () => {
  await open();
  assert.equal(page['#bal-form'].hidden, false);
  assert.deepEqual(page['#bal-person'].kids.map((o) => o.value), ['', 'e1']);
  STATE.me = { id: 's1', role: 'supervisor' };
  await open();
  assert.equal(page['#bal-form'].hidden, true);
});

test('BS-03 Save sends one adjust_leave with the server names, reloads, and says what was saved', async () => {
  await open();
  set({ '#bal-person': 'e1', '#bal-code': 'CL', '#bal-days': '-0.5', '#bal-reason': ' Wrong entry ' });
  page['#bal-form'].submit(); await flush(); await flush();
  assert.deepEqual(adjusts(), [{ p: { employee_id: 'e1', code: 'CL', days: -0.5, reason: 'Wrong entry' } }]);
  assert.equal(server.calls.filter((c) => c[0] === 'get_leave_balance').length, 2);
  assert.match(page['#status'].textContent, /CL -0\.5 for Eve One/);
});

test('BS-04 a bad form sends nothing: no person, a step that is not 0.5, a blank reason', async () => {
  await open();
  set({ '#bal-person': '', '#bal-code': 'CL', '#bal-days': '1', '#bal-reason': 'x' });
  page['#bal-form'].submit(); await flush();
  assert.match(page['#alert'].textContent, /Choose the person/);
  set({ '#bal-person': 'e1', '#bal-days': '0.75' });
  page['#bal-form'].submit(); await flush();
  assert.match(page['#alert'].textContent, /step of 0\.5/);
  assert.equal(adjusts().length, 0);
});

test('BS-05 "New joiner\'s month" sends CL +1 and SL +1 with the fixed reason; it needs a person', async () => {
  await open();
  page['#bal-joiner'].click(); await flush();
  assert.match(page['#alert'].textContent, /Choose the person/);
  set({ '#bal-person': 'e1' });
  page['#bal-joiner'].click(); await flush(); await flush();
  assert.deepEqual(adjusts(), [{ p: { employee_id: 'e1', code: 'CL', days: 1, reason: 'Joining month' } }, { p: { employee_id: 'e1', code: 'SL', days: 1, reason: 'Joining month' } }]);
});
