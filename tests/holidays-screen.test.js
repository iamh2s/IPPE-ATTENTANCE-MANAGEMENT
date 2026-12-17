// The Holidays section (js/holidays.js) driven in Node: a fake page, a fake server, js/api.js stubbed by a loader hook.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { indiaDate } from '../js/hours.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/holidays.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__hs.rpc(...a); export const state = globalThis.__hs.state; export const loadHolidays = (...a) => globalThis.__hs.loaded.push(a);'), shortCircuit: true };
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
  reset() { this.resets = (this.resets ?? 0) + 1; }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
  text() { return this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(''); }
}

const day = (n) => new Date(Date.parse(`${indiaDate()}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const STATE = { me: { role: 'hr' } }; // one object for every fresh copy of the screen: the api stub is loaded once
let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  page = Object.fromEntries(['#sec-holidays', '#hol-year', '#hol-form', '#hol-form-h', '#hol-date', '#hol-name', '#hol-clear', '#hol-cap', '#hol-table tbody', '#alert', '#status'].map((s) => [s, new N()]));
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  server = { list: [{ holiday_date: day(10), name: 'Founders Day' }], calls: [], fail: null };
  globalThis.__hs = {
    state: STATE,
    loaded: [],
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (server.fail && name !== 'get_holidays') throw Object.assign(new Error(server.fail), { code: server.fail });
      if (name === 'get_holidays') return structuredClone(server.list);
      if (name === 'delete_holiday') server.list = server.list.filter((h) => h.holiday_date !== args.p_date);
      return {};
    },
  };
});

const open = async (role = 'hr') => {
  globalThis.__hs.state.me.role = role;
  const m = await import(`../js/holidays.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
};
const buttons = () => page['#hol-table tbody'].all().filter((b) => b.tag === 'button');
const button = (label) => buttons().find((b) => b.attrs['aria-label']?.startsWith(label));

test('HS-01 everyone sees the list with the day of the week; an employee gets no form and no buttons', async () => {
  await open('employee');
  assert.match(page['#hol-table tbody'].text(), /Founders Day/);
  assert.equal(page['#hol-form'].hidden, true);
  assert.equal(buttons().length, 0);
  assert.deepEqual(server.calls[0], ['get_holidays', { p_from: `${indiaDate().slice(0, 4)}-01-01`, p_to: `${indiaDate().slice(0, 4)}-12-31` }]);
});

test('HS-02 HR sees the form and an Edit and Delete button named after the holiday; an empty year says so', async () => {
  await open('hr');
  assert.equal(page['#hol-form'].hidden, false);
  assert.ok(button('Edit Founders Day'));
  assert.ok(button('Delete Founders Day'));
  server.list = [];
  await open('hr');
  assert.match(page['#hol-table tbody'].text(), /No holidays listed for \d{4}\. Add the first one above\./);
});

test('HS-03 saving sends holiday_date and the trimmed name, re-reads the shared list, and says what was saved', async () => {
  await open();
  page['#hol-date'].value = day(20);
  page['#hol-name'].value = '  Pongal ';
  page['#hol-form'].submit();
  await flush();
  assert.deepEqual(server.calls.find(([c]) => c === 'upsert_holiday')[1], { p: { holiday_date: day(20), name: 'Pongal' } });
  assert.deepEqual(globalThis.__hs.loaded.at(-1), [true]);
  assert.match(page['#status'].textContent, /^Saved Pongal on /);
});

test('HS-04 a bad name or date is stopped before the server is asked', async () => {
  await open();
  page['#hol-date'].value = day(20);
  page['#hol-name'].value = 'Pon\ngal';
  page['#hol-form'].submit();
  await flush();
  assert.match(page['#alert'].textContent, /plain text/);
  page['#hol-name'].value = 'Pongal';
  page['#hol-date'].value = '';
  page['#hol-form'].submit();
  await flush();
  assert.match(page['#alert'].textContent, /date/i);
  assert.equal(server.calls.filter(([c]) => c === 'upsert_holiday').length, 0);
});

test('HS-05 the server refusing a holiday gets one plain sentence, not "Invalid input."', async () => {
  await open();
  page['#hol-date'].value = day(20);
  page['#hol-name'].value = 'Pongal';
  server.fail = 'invalid_input';
  page['#hol-form'].submit();
  await flush();
  assert.match(page['#alert'].textContent, /not accepted/);
});

test('HS-06 Delete needs a second click: nothing is sent until Confirm delete; Keep backs out', async () => {
  await open();
  button('Delete Founders Day').click();
  assert.ok(button('Confirm delete Founders Day'));
  assert.equal(server.calls.filter(([c]) => c === 'delete_holiday').length, 0);
  button('Keep Founders Day').click();
  assert.ok(button('Delete Founders Day'));
  button('Delete Founders Day').click();
  button('Confirm delete Founders Day').click();
  await flush();
  assert.deepEqual(server.calls.find(([c]) => c === 'delete_holiday')[1], { p_date: day(10) });
  assert.match(page['#status'].textContent, /^Deleted Founders Day, /);
  assert.match(page['#hol-table tbody'].text(), /No holidays listed/);
  assert.equal(document.activeElement, page['#hol-year']);
});

test('HS-07 Edit puts the holiday in the form so saving the same date renames it', async () => {
  await open();
  button('Edit Founders Day').click();
  assert.equal(page['#hol-date'].value, day(10));
  assert.equal(page['#hol-name'].value, 'Founders Day');
  assert.match(page['#hol-form-h'].textContent, /^Edit Founders Day/);
});
