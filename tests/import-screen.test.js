// The People import (js/import.js) driven in Node: a fake page, a fake server, js/api.js stubbed by a loader hook.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/import.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__im.rpc(...a); export const state = globalThis.__im.state; export const loadProfiles = async () => { globalThis.__im.reloaded++; };'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.fns = {}; this.textContent = ''; this.value = ''; this.dataset = {}; this.hidden = false; this.files = []; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  async fire(t) { for (const f of this.fns[t] ?? []) await f(); }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(''); }
}

const STATE = { me: { role: 'hr' }, profiles: [] };
let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const file = (name, text) => ({ name, text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
const CSV = 'emp_code,full_name,email,doj\n1001,Asha Rao,asha@gmail.com,03-04-2026\n1002,Ravi Kumar,ravi@gmail.com,\n';

beforeEach(() => {
  page = Object.fromEntries(['#sec-people', '#imp-file', '#imp-template', '#imp-save', '#imp-banner', '#imp-preview', '#imp-count', '#imp-table tbody', '#alert', '#status'].map((s) => [s, new N()]));
  page['#imp-save'].hidden = true;
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  server = { calls: [], fail: null, result: { created: 2, updated: 0, unchanged: 0 } };
  STATE.profiles = [];
  globalThis.__im = {
    state: STATE, reloaded: 0,
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (server.fail) throw server.fail;
      return server.result;
    },
  };
});

const open = async () => {
  const m = await import(`../js/import.js?n=${n++}`);
  globalThis.__saved = 0;
  m.init(() => { globalThis.__saved++; });
};
const choose = async (f) => { page['#imp-file'].files = [f]; await page['#imp-file'].fire('change'); await flush(); };

test('IS-01 choosing a CSV shows the preview, a Save button with the count, and sends nothing yet', async () => {
  await open();
  await choose(file('people.csv', CSV));
  assert.equal(page['#imp-preview'].hidden, false);
  assert.match(page['#imp-count'].textContent, /2 new, 0 changed, 0 unchanged, 0 with errors/);
  assert.match(page['#imp-table tbody'].text(), /Asha Rao/);
  assert.equal(page['#imp-save'].hidden, false);
  assert.equal(page['#imp-save'].textContent, 'Save 2 changes');
  assert.equal(server.calls.length, 0);
});

test('IS-02 Save sends one import_employees call with the checked rows, then reloads People and clears the preview', async () => {
  await open();
  await choose(file('people.csv', CSV));
  await page['#imp-save'].fire('click'); await flush();
  assert.equal(server.calls.length, 1);
  assert.equal(server.calls[0][0], 'import_employees');
  assert.deepEqual(server.calls[0][1].p.map((r) => [r.row, r.emp_code, r.doj]), [[2, '1001', '2026-04-03'], [3, '1002', '']]);
  assert.equal(globalThis.__im.reloaded, 1);
  assert.equal(globalThis.__saved, 1);
  assert.equal(page['#imp-preview'].hidden, true);
  assert.match(page['#status'].textContent, /2 added, 0 changed, 0 unchanged/);
});

test('IS-03 with an error row Save stays hidden and the message says nothing was saved', async () => {
  await open();
  await choose(file('people.csv', 'emp_code,full_name,email\n1,A,a@gmail.com\n2,B,not-an-email\n'));
  assert.equal(page['#imp-save'].hidden, true);
  assert.match(page['#imp-table tbody'].text(), /does not look like name@domain/);
  assert.match(page['#alert'].textContent + page['#status'].textContent, /Nothing was saved/);
  assert.equal(server.calls.length, 0);
});

test('IS-04 a server refusal names the row and says nothing was saved; the preview stays so HR can fix the file', async () => {
  await open();
  await choose(file('people.csv', CSV));
  server.fail = Object.assign(new Error('duplicate'), { code: 'duplicate', detail: 'row 3' });
  await page['#imp-save'].fire('click'); await flush();
  assert.match(page['#alert'].textContent, /Row 3: .*Nothing was saved/);
  assert.equal(page['#imp-preview'].hidden, false);
  assert.equal(globalThis.__im.reloaded, 0);
});

test('IS-05 a file that is not .xlsx or .csv is refused in plain words; a CSV without the columns says which', async () => {
  await open();
  await choose(file('people.xls', 'x'));
  assert.match(page['#alert'].textContent, /\.xlsx/);
  await choose(file('people.csv', 'a,b\n1,2\n'));
  assert.match(page['#alert'].textContent, /emp_code/);
  assert.equal(page['#imp-preview'].hidden, true);
});

test('IS-06 the preview shows what would change, old to new, for an existing person', async () => {
  STATE.profiles = [{ id: 'p1', emp_code: '1001', full_name: 'Asha Rao', email: 'asha@gmail.com', department: 'Stores', phone: '', doj: '2020-04-03', wfh_eligible: false, active: true }];
  await open();
  await choose(file('people.csv', 'emp_code,full_name,email,department\n1001,Asha Rao,asha@gmail.com,Dispatch\n'));
  assert.match(page['#imp-table tbody'].text(), /Department: Stores → Dispatch/);
  assert.equal(page['#imp-save'].textContent, 'Save 1 change');
});
