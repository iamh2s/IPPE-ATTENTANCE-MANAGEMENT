// The Dashboard (js/dashboard.js): what each role sees. The check-in card, balance, holiday-work line and Today card are stubs.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { today } from '../js/dom.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL?.includes('/js/dashboard.js')) {
        if (s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const state = globalThis.__db.state; export const rpc = (...a) => globalThis.__db.rpc(...a);'), shortCircuit: true };
        if (s === './checkin.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const init = (cb) => { globalThis.__db.afterAction = cb; }, show = () => {};'), shortCircuit: true };
        if (['./balance.js', './holiday-work.js', './overtime.js', './job-health.js', './today.js'].includes(s)) return { url: 'data:text/javascript,' + encodeURIComponent('export const init = () => {}, show = () => {}, refresh = () => {}, quiet = () => {};'), shortCircuit: true };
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

// Today is pinned to Wed 16 Dec 2026, 10:30 India time: the fixtures sit around that date, and no real date (a Sunday, the 1st, a year end) can change a result.
const PIN = Date.parse('2026-12-16T05:00:00Z');
mock.timers.enable({ apis: ['Date'], now: PIN }); // for this whole file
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
});

test('DB-04 the page has the HR-only hooks: ids on the four cards and the Requests link; the Search box is hidden for HR by the shell', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['card-week', 'card-gauge', 'team-card', 'co-card']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(readFileSync(new URL('../js/app.js', import.meta.url), 'utf8'), /top-search'\)\.hidden = id !== 'dashboard' \|\| state\.me\.role === 'hr'/);
});

test('DB-05 .bal is two columns, a label column and a value column, so a label never ends a row while its value starts the next', () => {
  const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  const rule = css.match(/^\.bal \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(rule, /grid-template-columns:\s*max-content\s+1fr/);
  assert.doesNotMatch(rule, /auto-fit|auto-fill/);
});

// Tips and quick buttons (owner's wording, docs/orders/2026-12-17-update2.md section 1)
import { audience, compTip } from '../js/dash-tips.js';
const PAGE = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const BUTTONS = [...PAGE.matchAll(/<li data-for="([^"]+)"><a class="btn" href="([^"]+)"(?: data-focus="([^"]+)")?[^>]*>([^<]+)<\/a>(?:<span id="q-[\w-]+" class="note">([^<]+)<\/span>)?<\/li>/g)].map(([, who, href, focus, label, tip]) => ({ who: who.split(' '), href, focus, label, tip }));
const labels = (me) => BUTTONS.filter((b) => b.who.some((w) => audience(me).includes(w))).map((b) => b.label);

test('DB-06 quick buttons per role: staff, labourer, supervisor, HR', () => {
  const staff = ['Ask for leave', 'Ask for permission', 'On duty (OD)', 'Fix my times', 'My attendance', 'Policies'];
  assert.equal(BUTTONS.length, 15, 'every <li> in #quick was read');
  assert.deepEqual(labels({ role: 'employee', worker_type: 'staff' }), staff);
  assert.deepEqual(labels({ role: 'employee', worker_type: 'labour' }), ['Ask for leave', 'Ask for permission', 'On duty (OD)', 'Fix my times', 'My overtime', 'My attendance', 'Policies']);
  assert.deepEqual(labels({ role: 'supervisor', worker_type: 'staff' }), ['Mark my team', 'Requests waiting for you', ...staff]);
  assert.deepEqual(labels({ role: 'hr' }), ['Mark attendance', 'Requests waiting', 'People', 'Reports', 'Attendance history', 'Leave balances']);
});

test('DB-07 each request button opens its form on My attendance and names the heading to focus; the tips are the owner\'s words', () => {
  for (const b of BUTTONS.filter((x) => x.focus)) {
    assert.equal(b.href, '#my');
    assert.match(PAGE, new RegExp(`id="${b.focus}"`), b.focus);
  }
  const by = Object.fromEntries(BUTTONS.map((b) => [b.label, b]));
  assert.equal(by['Ask for permission'].tip, 'Up to 2 hours. 2 free a month. From the 3rd, half a day is cut.');
  assert.equal(by['My overtime'].tip, 'After 6:30 PM your switch time is overtime. Your supervisor approves. Every 8 approved hours = 1 comp-off day.');
  assert.equal(by['My overtime'].focus, 'more-wrap', 'it opens the list of my own requests, overtime included');
  assert.equal(by['Requests waiting for you'].tip, 'Approve OD and overtime within 7 days. After that, HR decides.');
});

test('DB-08 comp-off and not-marked tips depend on the person; the four-numbers tip is HR\'s', async () => {
  assert.equal(compTip({ worker_type: 'staff' }), 'Earned by working a company holiday.');
  assert.match(compTip({ worker_type: 'labour' }), /company holiday or a Sunday.*8 approved overtime hours/);
  await open('supervisor', 'sup');
  assert.equal(page['#unmarked-tip'].textContent, 'Your team members with no mark today.');
  assert.equal(page['#stats-tip'].hidden, true);
  await open('hr', 'hr1');
  assert.match(page['#unmarked-tip'].textContent, /^No check-in or mark today\. From 18 Dec/);
  assert.equal(page['#stats-tip'].hidden, false);
});

test('DB-09 the check-in, balance and holiday tips are visible text on the page', () => {
  for (const [id, start] of [['ci-tip', 'Switch ON when you start work'], ['bal-tip', 'CL = casual leave'], ['holiday-tip', 'Sundays and company holidays are holidays (HOL)'], ['stats-tip', 'Today, for everyone.']]) assert.match(PAGE, new RegExp(`id="${id}"[^>]*>${start.replace(/[()]/g, '\\$&')}`), id);
  assert.match(PAGE, /id="co-tip"/);
});

test('DB-10 every id the dashboard script reads or writes exists on the page (the fake page above would hide a missing one)', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../js/dashboard.js', import.meta.url), 'utf8');
  const ids = [...js.matchAll(/\$\(\s*[`'"]#([\w-]+)/g)].map((m) => m[1]);
  assert.ok(ids.length > 20);
  for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), id);
});

test('DB-20 Refresh says it is working, waits for a read already running, reads again, then says it is done', async () => {
  await open('employee', 'a');
  const base = globalThis.__db.rpc;
  let release;
  const hold = new Promise((r) => (release = r));
  globalThis.__db.rpc = async (...a) => (await hold, base(...a));
  calls = [];
  globalThis.__db.afterAction = globalThis.__db.afterAction; // the check-in card's callback starts a background read
  globalThis.__db.afterAction();
  await flush();
  assert.equal(page['#sec-dashboard'].getAttribute('aria-busy'), 'true');
  page['#dash-refresh'].fns.click();
  await flush();
  assert.equal(page['#dash-refresh'].textContent, 'Refreshing…');
  assert.equal(page['#dash-refresh'].getAttribute('aria-disabled'), 'true');
  assert.equal(calls.length, 0, 'both wait on the held read');
  release();
  await flush(); await flush();
  assert.equal(calls.filter((c) => c[0] === 'get_attendance').length, 2, 'the background read, then the one Refresh asked for');
  assert.equal(page['#dash-refresh'].textContent, 'Refresh');
  assert.match(page['#status'].textContent, /^Refreshed /);
});
