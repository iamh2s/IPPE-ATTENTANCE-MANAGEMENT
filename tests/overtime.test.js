// The Overtime cards on the dashboard (js/overtime.js) driven in Node: a fake page, a fake server, js/api.js stubbed by a loader hook.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { today } from '../js/dom.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/overtime.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__ot.rpc(...a); export const state = globalThis.__ot.state;'), shortCircuit: true };
      return next(s, c);
    }`),
);

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.hidden = false; this.dataset = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { if (t === 'click') (this.fns ??= []).push(f); }
  click() { this.fns?.forEach((f) => f()); }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
  text() { return this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(''); }
}

const STATE = { me: {} };
let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const D = today();
const ot = (o = {}) => ({ id: 5, employee_id: 'l1', full_name: 'Lal Labour', att_date: D, from: '18:40', to: '20:10', minutes: 90, auto: true, hr_set: false, note: 'Recorded automatically from the switch', status: 'pending', can_decide: true, check_in: `${D}T03:30:00Z`, check_out: `${D}T14:40:00Z`, auto_out: false, last_inside_at: `${D}T14:35:00Z`, ...o });

beforeEach(() => {
  page = Object.fromEntries(['#ot-card', '#ot-mine', '#ot-tip', '#ot-table tbody', '#ot-mine-text', '#h-ot', '#alert', '#status'].map((s) => [s, new N()]));
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  server = { list: [ot()], mine: [], fail: null, calls: [] };
  STATE.me = { id: 'boss', role: 'hr', worker_type: 'staff' };
  globalThis.__ot = {
    state: STATE,
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (name === 'get_overtime') return structuredClone(args.p_status === 'all' ? server.mine : server.list);
      if (server.fail) throw Object.assign(new Error(server.fail), { code: server.fail });
      if (name === 'decide_overtime') server.list = [];
      else if (name === 'set_overtime_minutes') server.list = server.list.map((r) => ({ ...r, minutes: args.p_minutes, hr_set: true }));
      return {};
    },
  };
});

const open = async () => {
  const m = await import(`../js/overtime.js?n=${n++}`);
  await m.show();
  await flush();
};
const button = (label) => page['#ot-table tbody'].all().find((b) => b.tag === 'button' && b.attrs['aria-label']?.startsWith(label));
const sent = (name) => server.calls.find(([c]) => c === name)?.[1];

test('OT-01 HR sees each waiting entry: person, day, hours, the three times, Change hours, Approve and Reject', async () => {
  await open();
  assert.equal(page['#ot-card'].hidden, false);
  assert.equal(page['#ot-mine'].hidden, true);
  assert.match(page['#ot-table tbody'].text(), /Lal Labour.*1 h 30 min.*ON 6:40 PM, last OFF 8:10 PM, last seen inside 8:05 PM/);
  assert.equal(button('Change hours').attrs['aria-label'], `Change hours, Lal Labour, ${page['#ot-table tbody'].text().match(/\d+ \w+ \d{4}/)[0]}`);
  assert.ok(button('Approve') && button('Reject'));
});

test('OT-02 a supervisor gets Approve and Reject only, and only for entries the server lets them decide', async () => {
  STATE.me = { id: 'sup', role: 'supervisor', worker_type: 'staff' };
  server.list = [ot(), ot({ id: 6, full_name: 'Other Team', can_decide: false })];
  await open();
  assert.ok(button('Approve') && button('Reject'));
  assert.equal(button('Change hours'), undefined);
  assert.doesNotMatch(page['#ot-table tbody'].text(), /Other Team/);
});

test('OT-03 Approve and Reject send p_id and p_approve, reload, say the result, and keep focus on the card', async () => {
  await open();
  button('Approve').click();
  await flush();
  assert.deepEqual(sent('decide_overtime'), { p_id: 5, p_approve: true });
  assert.match(page['#status'].textContent, /^Approved: Lal Labour, overtime 1 h 30 min on /);
  assert.match(page['#ot-table tbody'].text(), /No overtime is waiting\./);
  assert.equal(document.activeElement, page['#h-ot']);
});

test('OT-04 Change hours asks for the hours, sends minutes, and refuses a bad answer in words without calling the server', async () => {
  await open();
  const answers = ['2:30', ' Phone was off for an hour '];
  globalThis.prompt = () => answers.shift();
  button('Change hours').click();
  await flush();
  assert.deepEqual(sent('set_overtime_minutes'), { p_id: 5, p_minutes: 150, p_reason: 'Phone was off for an hour' });
  assert.match(page['#status'].textContent, /now 2 h 30 min/);
  assert.match(page['#ot-table tbody'].text(), /2 h 30 min, set by HR/);
  server.calls.length = 0;
  globalThis.prompt = () => '9';
  button('Change hours').click();
  await flush();
  assert.match(page['#alert'].textContent, /at most 8 hours/);
  const again = ['2', '   ']; // hours fine, reason blank: nothing is sent
  globalThis.prompt = () => again.shift();
  button('Change hours').click();
  await flush();
  assert.match(page['#alert'].textContent, /Type a reason/);
  assert.equal(sent('set_overtime_minutes'), undefined);
  globalThis.prompt = () => null; // Cancel
  button('Change hours').click();
  await flush();
  assert.equal(sent('set_overtime_minutes'), undefined);
  delete globalThis.prompt;
});

test('OT-05 a refusal (already decided) shows its own text and the list catches up', async () => {
  await open();
  server.fail = 'already_decided';
  server.list = [];
  button('Approve').click();
  await flush();
  assert.ok(page['#alert'].textContent.length > 0);
  assert.match(page['#ot-table tbody'].text(), /No overtime is waiting\./);
});

test('OT-06 a labourer sees "My overtime this month": approved and waiting hours of this month only', async () => {
  STATE.me = { id: 'l1', role: 'employee', worker_type: 'labour' };
  server.mine = [ot({ status: 'approved', minutes: 120 }), ot({ id: 6, status: 'pending', minutes: 45 }), ot({ id: 7, att_date: '2020-01-02', status: 'approved', minutes: 600 })];
  await open();
  assert.equal(page['#ot-mine'].hidden, false);
  assert.equal(page['#ot-card'].hidden, true);
  assert.equal(page['#ot-mine-text'].textContent, 'Approved: 2 h 00 min. Waiting for approval: 45 min.');
  assert.deepEqual(sent('get_overtime'), { p_status: 'all' });
});

test('OT-07 admin staff and other employees see neither card, and no read is made', async () => {
  STATE.me = { id: 'e1', role: 'employee', worker_type: 'staff' };
  await open();
  assert.equal(page['#ot-card'].hidden, true);
  assert.equal(page['#ot-mine'].hidden, true);
  assert.equal(server.calls.length, 0);
});

test('OT-08 every id the module reads exists in index.html, and the tables are labelled regions', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const src = readFileSync(new URL('../js/overtime.js', import.meta.url), 'utf8');
  for (const [, id] of src.matchAll(/\$\('#([\w-]+)/g)) assert.ok(html.includes(`id="${id}"`), `#${id}`);
  assert.match(html, /role="region" aria-label="Overtime waiting table"/);
});
