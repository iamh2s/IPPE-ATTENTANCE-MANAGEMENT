// The Dashboard balance card (js/balance.js) in Node: a fake page and a fake server.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/balance.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__bc.rpc(...a); export const state = globalThis.__bc.state;'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.hidden = false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(' '); }
}
let page, server, n = 0;
const B = { employee_id: 'me', year: 2026, cl: { used: 2.5, balance: 10.5 }, sl: { used: 1, balance: 8 }, el: { eligible: true, unlocks_on: '2099-01-01', used: 0, balance: 0 }, co: { used: 1, balance: 1 }, adjustments: [{ code: 'CL', days: 1, reason: 'Joining month', created_by_name: 'Hana HR' }] };

beforeEach(() => {
  page = Object.fromEntries(['#bal-card', '#bal-year', '#bal-list', '#bal-adj'].map((s) => [s, new N()]));
  globalThis.document = { querySelector: (s) => page[s], createElement: (t) => new N(t) };
  server = { rows: [structuredClone(B)], fail: false, calls: [] };
  globalThis.__bc = { state: { me: { id: 'me' } }, rpc: async (name, args) => { server.calls.push([name, args]); if (server.fail) throw new Error('x'); return structuredClone(server.rows); } };
});
const open = async () => { const m = await import(`../js/balance.js?n=${n++}`); await m.show(); };

test('BC-01 the card shows my year, each balance as used and left, EL with its unlock day, and HR adjustments', async () => {
  await open();
  assert.deepEqual(server.calls[0], ['get_leave_balance', { p_employee: 'me' }]);
  assert.equal(page['#bal-card'].hidden, false);
  assert.equal(page['#bal-year'].textContent, '2026');
  const t = page['#bal-list'].text();
  assert.match(t, /Casual leave \(CL\) 2\.5 used, 10\.5 left/);
  assert.match(t, /Earned leave \(EL\) 15 days, unlocks on 01 Jan 2099/);
  assert.match(t, /Comp-off 1 used, 1 left/);
  assert.match(page['#bal-adj'].text(), /HR adjustment: CL \+1: Joining month \(Hana HR\)/);
});

test('BC-02 a balance below zero is marked over; a read failure hides the card instead of breaking the Dashboard', async () => {
  server.rows[0].cl = { used: 13, balance: -1 };
  await open();
  const over = page['#bal-list'].kids.find((k) => k.attrs.class === 'over');
  assert.match(over.text(), /over by 1/);
  server.fail = true;
  await open();
  assert.equal(page['#bal-card'].hidden, true);
});
