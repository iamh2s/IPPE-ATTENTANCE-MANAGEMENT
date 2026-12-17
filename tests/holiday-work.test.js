// HR's "N holiday-work requests waiting" line on the Dashboard (js/holiday-work.js), driven in Node.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/holiday-work.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__hw.rpc(...a); export const state = globalThis.__hw.state;'), shortCircuit: true };
      return next(s, c);
    }`),
);

const STATE = { me: { id: 'boss', role: 'hr' } };
let page, server, n = 0;
beforeEach(() => {
  page = { '#hw-card': { hidden: true }, '#hw-link': { textContent: '' } };
  globalThis.document = { querySelector: (s) => page[s] };
  server = { rows: [{ id: 1 }, { id: 2 }], fail: false, calls: [] };
  STATE.me.role = 'hr';
  globalThis.__hw = { state: STATE, rpc: async (name, args) => { server.calls.push([name, args]); if (server.fail) throw new Error('x'); return server.rows; } };
});
const open = async () => (await import(`../js/holiday-work.js?n=${n++}`)).show();

test('HW-01 HR sees how many wait, as a link text with the right plural', async () => {
  await open();
  assert.deepEqual(server.calls, [['get_holiday_work_requests', { p_status: 'pending' }]]);
  assert.equal(page['#hw-card'].hidden, false);
  assert.equal(page['#hw-link'].textContent, '2 holiday-work requests waiting');
  server.rows = [{ id: 1 }];
  await open();
  assert.equal(page['#hw-link'].textContent, '1 holiday-work request waiting');
});

test('HW-02 nothing waiting, a read failure, or anyone but HR: the line stays hidden', async () => {
  server.rows = [];
  await open();
  assert.equal(page['#hw-card'].hidden, true);
  server.rows = [{ id: 1 }];
  server.fail = true;
  await open();
  assert.equal(page['#hw-card'].hidden, true);
  server.fail = false;
  STATE.me.role = 'supervisor';
  server.calls = [];
  await open();
  assert.equal(page['#hw-card'].hidden, true);
  assert.equal(server.calls.length, 0, 'a supervisor does not even ask');
});

test('HW-03 the line keeps showing while the new number loads (no flicker on every visit)', async () => {
  await open();
  assert.equal(page['#hw-card'].hidden, false);
  let release;
  globalThis.__hw.rpc = () => new Promise((r) => (release = r));
  const m = await import(`../js/holiday-work.js?n=${n++}`);
  const pending = m.show();
  assert.equal(page['#hw-card'].hidden, false, 'still visible while the read runs');
  release([{ id: 1 }]);
  await pending;
  assert.equal(page['#hw-card'].hidden, false);
});
