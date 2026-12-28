// "Ask for leave" in My attendance (js/ask.js), driven in Node:
// a fake page, a fake server, js/api.js stubbed by a loader hook.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { indiaDate } from '../js/hours.js';

// Today is pinned to Wed 16 Dec 2026, 10:30 India time: the fixtures sit around that date, and no real date (a Sunday, the 1st, a year end) can change a result.
const PIN = Date.parse('2026-12-16T05:00:00Z');

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/ask.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__ak.rpc(...a); export const state = globalThis.__ak.state;'), shortCircuit: true };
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
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
  text() { return this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(''); }
}

const day = (n) => new Date(Date.parse(`${indiaDate()}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const isSun = (d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0;
const workday = (from, step) => { let n = from; while (isSun(day(n))) n += step; return day(n); }; // the first day that is not a Sunday
const CODES = ['P', 'CL', 'SL', 'HL', 'LOP', 'CO'].map((code) => ({ code, label: { P: 'Present', CL: 'Casual leave', SL: 'Sick leave', HL: 'Half-day leave', LOP: 'Loss of pay', CO: 'Comp-off' }[code], active: true }));
const STATE = { me: { id: 'me' }, codes: CODES, codeOf: new Map(CODES.map((c) => [c.code, c])), holidays: new Set() }; // one object: the api stub is loaded once
let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));

const leave = (o = {}) => ({ id: 5, employee_id: 'me', full_name: 'Eve One', code: 'CL', from_date: day(3), to_date: day(4), days: 2, reason: 'Family function', status: 'pending', decided_by_name: null, created_at: `${day(0)}T05:00:00Z`, can_decide: false, ...o });

afterEach(() => mock.timers.reset());
beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: PIN });
  const ids = ['#leave-form', '#leave-code', '#leave-from', '#leave-to', '#leave-reason', '#leave-table tbody', '#ask-note', '#alert', '#status'];
  page = Object.fromEntries(ids.map((s) => [s, new N()]));
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  STATE.holidays = new Set();
  server = {
    leave: [leave(), leave({ id: 6, employee_id: 'other', full_name: 'Zed Other' })],
    balance: [{ cl: { balance: 10.5 }, sl: { balance: 8 }, el: { eligible: false, unlocks_on: null, balance: 0 }, co: { balance: 1 } }],
    calls: [],
    fail: null,
  };
  globalThis.__ak = {
    state: STATE,
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (name === 'get_leave_requests') return structuredClone(server.leave);
      if (name === 'get_leave_balance') return structuredClone(server.balance);
      if (server.fail) throw Object.assign(new Error(server.fail), { code: server.fail });
      return name === 'request_leave' ? leave({ id: 7, days: 3 }) : {};
    },
  };
});

const open = async () => {
  const m = await import(`../js/ask.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
  return m;
};
const send = async (form) => { page[form].submit(); await flush(); await flush(); };
const options = (sel) => page[sel].kids.map((o) => [o.value, o.text()]);
const fillLeave = (o = {}) => Object.assign(page['#leave-code'], { value: 'CL' }) && Object.assign(page['#leave-from'], { value: day(3) }) && Object.assign(page['#leave-to'], { value: day(5) }) && Object.assign(page['#leave-reason'], { value: 'Family function' }) && Object.entries(o).forEach(([k, v]) => { page[k].value = v; });

test('AK-01 show reads my leave requests and my balance, with the server names for the arguments, and no comp-off request is read', async () => {
  await open();
  assert.deepEqual(server.calls.map(([name]) => name).sort(), ['get_leave_balance', 'get_leave_requests']);
  assert.deepEqual(server.calls.find(([name]) => name === 'get_leave_requests')[1], { p_status: 'all' });
});

test('AK-02 the leave form offers the five leave codes by name, and the list shows only my requests with a status', async () => {
  await open();
  assert.deepEqual(options('#leave-code').map(([v]) => v), ['CL', 'SL', 'HL', 'LOP', 'CO']);
  assert.match(options('#leave-code')[0][1], /Casual leave/);
  const t = page['#leave-table tbody'].text();
  assert.match(t, /Casual leave, 2 days/);
  assert.match(t, /Family function/);
  assert.match(t, /Waiting/);
  assert.doesNotMatch(t, /Zed Other|Other/);
});

test('AK-03 a waiting request has a Cancel button named after the days; an approved one has none', async () => {
  server.leave = [leave(), leave({ id: 6, status: 'approved', decided_by_name: 'Sam Super' })];
  await open();
  const cancels = page['#leave-table tbody'].all().filter((b) => b.tag === 'button');
  assert.equal(cancels.length, 1);
  assert.match(cancels[0].attrs['aria-label'], /^Cancel leave request/);
  cancels[0].click();
  await flush(); await flush();
  assert.deepEqual(server.calls.find(([name]) => name === 'cancel_leave'), ['cancel_leave', { p_id: 5 }]);
  assert.match(page['#status'].textContent, /cancelled/i);
});

test('AK-04 sending leave: the arguments are exactly the server ones, then the lists are read again and the reason is cleared', async () => {
  await open();
  fillLeave();
  await send('#leave-form');
  assert.deepEqual(server.calls.find(([name]) => name === 'request_leave'), ['request_leave', { p: { code: 'CL', from_date: day(3), to_date: day(5), reason: 'Family function' } }]);
  assert.equal(server.calls.filter(([name]) => name === 'get_leave_requests').length, 2);
  assert.equal(page['#leave-reason'].value, '');
  assert.match(page['#status'].textContent, /sent/i);
  assert.equal(page['#alert'].textContent, '');
});

test('AK-05 a problem with the form is shown at once and nothing is sent', async () => {
  await open();
  fillLeave({ '#leave-reason': '   ' });
  await send('#leave-form');
  assert.match(page['#alert'].textContent, /reason/i);
  fillLeave({ '#leave-code': 'HL' }); // half-day over three days
  await send('#leave-form');
  assert.match(page['#alert'].textContent, /one day/i);
  assert.equal(server.calls.filter(([name]) => name === 'request_leave').length, 0);
});

test('AK-06 the server answers overlap, no_comp_off and invalid_input with a sentence a person can act on', async () => {
  await open();
  for (const [code, re] of [['overlap', /already have a waiting or approved request of this kind/], ['no_comp_off', /not have enough comp-off/], ['invalid_input', /not accepted/i]]) {
    server.fail = code;
    fillLeave();
    await send('#leave-form');
    assert.match(page['#alert'].textContent, re, code);
    assert.equal(page['#leave-reason'].value, 'Family function', 'the text stays so it can be corrected');
  }
});

test('AK-12 a failed read only shows a note: the forms stay', async () => {
  await open();
  const before = page['#leave-form'];
  globalThis.__ak.rpc = async () => { throw Object.assign(new Error('x'), { code: 'rate_limited' }); };
  const m = await import(`../js/ask.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
  assert.match(page['#ask-note'].textContent, /could not be loaded/);
  assert.equal(page['#leave-form'], before);
});

test('AK-13 EL is offered only to someone the server gives EL; a labourer or an unreadable balance does not see it', async () => {
  const el = { code: 'EL', label: 'Earned leave', active: true };
  STATE.codes = [...CODES, el];
  STATE.codeOf = new Map(STATE.codes.map((c) => [c.code, c]));
  try {
    await open();
    assert.equal(options('#leave-code').some(([v]) => v === 'EL'), false);
    server.balance = [{ cl: { balance: 10.5 }, sl: { balance: 8 }, el: { eligible: true, unlocks_on: null, balance: 15 }, co: { balance: 1 } }];
    await open();
    assert.equal(options('#leave-code').some(([v]) => v === 'EL'), true);
  } finally {
    STATE.codes = CODES;
    STATE.codeOf = new Map(CODES.map((c) => [c.code, c]));
  }
});

test('AK-14 asking for more CL than is left is stopped with the numbers; nothing is sent', async () => {
  server.balance[0].cl.balance = 1;
  await open();
  fillLeave();
  await send('#leave-form');
  assert.match(page['#alert'].textContent, /1 casual leave left.*asks for [23]/);
  assert.equal(server.calls.some(([name]) => name === 'request_leave'), false);
});

test('AK-15 working from home never blocks leave: a WFH-eligible person asks and the request is sent', async () => {
  STATE.me = { id: 'me', wfh_eligible: true };
  try {
    await open();
    fillLeave();
    await send('#leave-form');
    assert.equal(server.calls.some(([name]) => name === 'request_leave'), true);
    assert.equal(page['#alert'].textContent, '');
  } finally {
    STATE.me = { id: 'me' };
  }
});

test('AK-16 the page has no comp-off request form: a comp-off day is asked as leave with code CO, which the leave form offers', async () => {
  await open();
  assert.ok(options('#leave-code').some(([v]) => v === 'CO'));
  assert.equal(server.calls.some(([name]) => /comp_off_requests|request_comp_off/.test(name)), false);
});
