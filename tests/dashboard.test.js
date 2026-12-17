// The Dashboard (js/dashboard.js): what each role sees. The check-in card, balance, holiday-work line and Today card are stubs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { today } from '../js/dom.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL?.includes('/js/dashboard.js')) {
        if (s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const state = globalThis.__db.state; export const rpc = (...a) => globalThis.__db.rpc(...a);'), shortCircuit: true };
        if (['./checkin.js', './balance.js', './holiday-work.js', './today.js'].includes(s)) return { url: 'data:text/javascript,' + encodeURIComponent('export const init = () => {}, show = () => {}, refresh = () => {}, quiet = () => {};'), shortCircuit: true };
      }
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.fns = {}; this.textContent = ''; this.value = ''; this.hidden = false; this.dataset = {}; this.style = { setProperty() {} }; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { this.fns[t] = f; }
  get children() { return this.kids; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(' '); }
}

const T = today();
const MONTH_START = `${T.slice(0, 8)}01`;
const CODES = ['P', 'A', 'CL', 'WFH', 'OD'].map((code) => ({ code, label: code, active: true, present_value: 1 }));
const STATE = { me: {} }; // one object: the api stub keeps the first one it sees
let page, calls, n = 0;
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const prof = (id, name, extra = {}) => ({ id, full_name: name, emp_code: id.toUpperCase(), department: 'Site', active: true, supervisor_id: null, ...extra });
const mark = (id, status, date = T) => ({ employee_id: id, att_date: date, status });

beforeEach(() => {
  page = new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });
  globalThis.document = { querySelector: (s) => page[s], createElement: (t) => new N(t), body: new N('body') };
  globalThis.matchMedia = () => ({ matches: true });
  calls = [];
  Object.assign(STATE, {
    codes: CODES,
    codeOf: new Map(CODES.map((c) => [c.code, c])),
    profiles: [prof('hr1', 'Hema HR'), prof('sup', 'Sam Super'), prof('a', 'Asha One', { supervisor_id: 'sup' }), prof('b', 'Ravi Two', { supervisor_id: 'sup' }), prof('z', 'Zed Else', { supervisor_id: 'other' })],
  });
  globalThis.__db = {
    state: STATE,
    rpc: async (name, args) => {
      calls.push([name, args]);
      if (name === 'get_attendance') return [mark('a', 'P'), mark('b', 'CL'), mark('z', 'A'), mark('a', 'A', MONTH_START), mark('b', 'P', MONTH_START)].filter((r, i, all) => all.findIndex((x) => x.employee_id === r.employee_id && x.att_date === r.att_date) === i);
      return [];
    },
  };
});

async function open(role, id) {
  STATE.me = { id, role, full_name: 'Someone', doj: '2020-01-01' };
  const m = await import(`../js/dashboard.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
}

const OWN_CARDS = ['#card-week', '#card-gauge', '#team-card', '#co-card'];

test('DB-01 an employee and a supervisor keep the whole dashboard: week, month, team and comp-off cards, the comp-off read and the month window', async () => {
  for (const [role, id] of [['employee', 'a'], ['supervisor', 'sup']]) {
    calls = [];
    await open(role, id);
    for (const c of OWN_CARDS) assert.equal(page[c].hidden, false, `${role} ${c}`);
    assert.equal(page['#req-card'].hidden, true, `${role}: only HR has the Requests link`);
    assert.deepEqual(calls.map((c) => c[0]).sort(), ['get_attendance', 'get_comp_off']);
    assert.notEqual(calls.find((c) => c[0] === 'get_attendance')[1].p_from, T, 'the week and month, not just today');
  }
});

test('DB-02 HR loses the week chart, the month gauge, the team list and the comp-off card, and reads only today', async () => {
  await open('hr', 'hr1');
  for (const c of OWN_CARDS) assert.equal(page[c].hidden, true, c);
  assert.deepEqual(calls, [['get_attendance', { p_from: T, p_to: T }]], 'one read, today only; no comp-off call');
});

test('DB-03 HR keeps the four numbers and who is not marked, and gets one plain Requests link; the numbers count everyone', async () => {
  await open('hr', 'hr1');
  assert.equal(page['#dash-stats'].hidden ?? false, false);
  assert.equal(page['#unmarked-card'].hidden, false);
  assert.equal(page['#unmarked-list'].kids.length, 2, 'Hema and Sam have no mark today');
  assert.equal(page['#req-card'].hidden, false);
});

test('DB-04 the page has the HR-only hooks: ids on the four cards and the Requests link; the Search box is hidden for HR by the shell', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['card-week', 'card-gauge', 'team-card', 'co-card', 'req-card']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(readFileSync(new URL('../js/app.js', import.meta.url), 'utf8'), /top-search'\)\.hidden = id !== 'dashboard' \|\| state\.me\.role === 'hr'/);
});

test('DB-05 .bal is two columns, a label column and a value column, so a label never ends a row while its value starts the next', () => {
  const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  const rule = css.match(/^\.bal \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(rule, /grid-template-columns:\s*max-content\s+1fr/);
  assert.doesNotMatch(rule, /auto-fit|auto-fill/);
});
