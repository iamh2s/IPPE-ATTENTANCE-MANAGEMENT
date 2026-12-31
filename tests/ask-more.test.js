// On-duty (OD), overtime and permission forms in My attendance (js/ask-more.js), driven in Node: fake page, fake server, js/api.js stubbed.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { indiaDate } from '../js/hours.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/ask-more.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__am.rpc(...a); export const state = globalThis.__am.state;'), shortCircuit: true };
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
  fire(t) { (this.fns[t] ?? []).forEach((f) => f()); }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(''); }
}

const day = (n) => new Date(Date.parse(`${indiaDate()}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const isSun = (d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0;
const workday = (from, step) => { let n = from; while (isSun(day(n))) n += step; return day(n); };
const STATE = { me: { id: 'me', role: 'employee' }, profiles: [], holidays: new Set() }; // one object: the api stub is loaded once
let page, server, n = 0;
const flush = () => new Promise((r) => setImmediate(r));
const created = (k) => `${day(-1)}T0${k}:00:00Z`;

beforeEach(() => {
  const ids = ['#od-form', '#od-for-wrap', '#od-for', '#od-date', '#od-from', '#od-to', '#od-place', '#od-reason', '#ot-form', '#ot-for', '#ot-date', '#ot-from', '#ot-to', '#ot-note', '#pm-form', '#pm-date', '#pm-from', '#pm-to', '#pm-reason', '#pm-count', '#pm-warn', '#more-table tbody', '#ask-note', '#alert', '#status'];
  page = Object.fromEntries(ids.map((s) => [s, new N()]));
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  STATE.me = { id: 'me', role: 'employee' };
  STATE.profiles = [];
  STATE.holidays = new Set();
  server = {
    od: [{ id: 1, employee_id: 'me', att_date: day(2), place: 'Site B', reason: 'Pour', status: 'pending', requested_by_name: 'Eve', decided_by_name: null, created_at: created(1) }, { id: 2, employee_id: 'other', att_date: day(2), place: 'X', reason: 'Y', status: 'pending', created_at: created(2) }],
    ot: [{ id: 3, employee_id: 'me', att_date: day(-2), from: '18:00', to: '20:00', minutes: 120, note: 'Slab', status: 'approved', decided_by_name: 'Sam', created_at: created(3) }],
    pm: [],
    hw: [],
    calls: [], fail: null,
  };
  globalThis.__am = {
    state: STATE,
    rpc: async (name, args) => {
      server.calls.push([name, args]);
      if (name === 'get_od_requests') return structuredClone(server.od);
      if (name === 'get_overtime') return structuredClone(server.ot);
      if (name === 'get_permissions') return structuredClone(server.pm);
      if (name === 'get_holiday_work_requests') return structuredClone(server.hw);
      if (server.fail) throw Object.assign(new Error(server.fail), { code: server.fail });
      return {};
    },
  };
});

const open = async () => {
  const m = await import(`../js/ask-more.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
};
const send = async (form) => { page[form].submit(); await flush(); await flush(); };
const calls = (name) => server.calls.filter((c) => c[0] === name);

test('AM-01 show reads the three lists with the server names; the list holds only my requests, newest first, with a Cancel on waiting ones', async () => {
  await open();
  for (const [name, arg] of [['get_od_requests', { p_status: 'all' }], ['get_overtime', { p_status: 'all' }], ['get_permissions', { p_status: 'all' }]]) assert.deepEqual(calls(name)[0][1], arg);
  const rows = page['#more-table tbody'].kids.map((r) => r.text());
  assert.equal(rows.length, 2);
  assert.match(rows[0], /Overtime 6:00 PM to 8:00 PM \(2 h 00 min\).*Slab.*Approved/);
  assert.match(rows[1], /On duty at Site B.*Pour.*Waiting/);
  assert.ok(page['#more-table tbody'].all().find((b) => b.tag === 'button' && /Cancel on-duty request/.test(b.attrs['aria-label'])));
});

test('AM-02 an OD request sends request_od for myself; a supervisor can pick someone in their team', async () => {
  await open();
  Object.assign(page['#od-date'], { value: workday(1, 1) }); Object.assign(page['#od-from'], { value: '10:00' }); Object.assign(page['#od-to'], { value: '16:00' }); Object.assign(page['#od-place'], { value: ' Site B, Hosur ' }); Object.assign(page['#od-reason'], { value: 'Pour supervision' });
  await send('#od-form');
  assert.deepEqual(calls('request_od')[0][1], { p: { att_date: workday(1, 1), from: '10:00', to: '16:00', place: 'Site B, Hosur', reason: 'Pour supervision' } });
  assert.equal(page['#od-for-wrap'].hidden, true);
  STATE.me = { id: 'sup', role: 'supervisor' };
  STATE.profiles = [{ id: 'm1', full_name: 'Maya Team', supervisor_id: 'sup', active: true }, { id: 'm2', full_name: 'Off Team', supervisor_id: 'x', active: true }];
  await open();
  assert.equal(page['#od-for-wrap'].hidden, false);
  assert.deepEqual(page['#od-for'].kids.map((o) => o.value), ['', 'm1']);
  Object.assign(page['#od-for'], { value: 'm1' }); Object.assign(page['#od-date'], { value: workday(1, 1) }); Object.assign(page['#od-from'], { value: '09:30' }); Object.assign(page['#od-to'], { value: '13:00' }); Object.assign(page['#od-place'], { value: 'Site C' }); Object.assign(page['#od-reason'], { value: 'Audit' });
  server.calls = [];
  await send('#od-form');
  assert.deepEqual(calls('request_od')[0][1], { p: { employee_id: 'm1', att_date: workday(1, 1), from: '09:30', to: '13:00', place: 'Site C', reason: 'Audit' } });
});

test('AM-03 a bad form sends nothing and says what to fix (OD without a place, overtime backwards, permission over 2 hours)', async () => {
  await open();
  Object.assign(page['#od-date'], { value: workday(1, 1) }); Object.assign(page['#od-from'], { value: '10:00' }); Object.assign(page['#od-to'], { value: '16:00' }); Object.assign(page['#od-place'], { value: '' }); Object.assign(page['#od-reason'], { value: 'x' });
  await send('#od-form');
  assert.match(page['#alert'].textContent, /place/i);
  await send('#ot-form');
  assert.match(page['#alert'].textContent, /Pick the labourer/);
  Object.assign(page['#ot-for'], { value: 'l1' }); Object.assign(page['#ot-date'], { value: day(-1) }); Object.assign(page['#ot-from'], { value: '20:00' }); Object.assign(page['#ot-to'], { value: '18:00' }); Object.assign(page['#ot-note'], { value: 'x' });
  await send('#ot-form');
  assert.match(page['#alert'].textContent, /after From/);
  const d = workday(1, 1);
  Object.assign(page['#pm-date'], { value: d }); Object.assign(page['#pm-from'], { value: '10:00' }); Object.assign(page['#pm-to'], { value: '12:30' }); Object.assign(page['#pm-reason'], { value: 'Bank' });
  await send('#pm-form');
  assert.match(page['#alert'].textContent, /half-day leave/);
  assert.equal(calls('request_od').length + calls('request_overtime').length + calls('request_permission').length, 0);
});

test('AM-04 overtime and permission send their own RPC with the HH:MM times and trimmed text', async () => {
  await open();
  STATE.me = { id: 'me', role: 'hr' };
  STATE.profiles = [{ id: 'l1', full_name: 'Lal Labour', worker_type: 'labour', active: true }];
  await open();
  Object.assign(page['#ot-for'], { value: 'l1' }); Object.assign(page['#ot-date'], { value: day(-1) }); Object.assign(page['#ot-from'], { value: '18:30' }); Object.assign(page['#ot-to'], { value: '20:00' }); Object.assign(page['#ot-note'], { value: ' Slab casting ' });
  await send('#ot-form');
  assert.deepEqual(calls('request_overtime')[0][1], { p: { employee_id: 'l1', att_date: day(-1), from: '18:30', to: '20:00', note: 'Slab casting' } });
  const d = workday(1, 1);
  Object.assign(page['#pm-date'], { value: d }); Object.assign(page['#pm-from'], { value: '10:00' }); Object.assign(page['#pm-to'], { value: '11:30' }); Object.assign(page['#pm-reason'], { value: ' Bank ' });
  await send('#pm-form');
  assert.deepEqual(calls('request_permission')[0][1], { p: { att_date: d, from: '10:00', to: '11:30', reason: 'Bank' } });
  assert.match(page['#status'].textContent, /Permission request sent/);
});

test('AM-05 the permission counter says how many free ones are used this month, and warns once both are', async () => {
  const d = workday(1, 1);
  server.pm = [{ id: 1, employee_id: 'me', att_date: d, from: '10:00', to: '11:00', minutes: 60, reason: 'a', status: 'approved', created_at: created(1) }];
  await open();
  Object.assign(page['#pm-date'], { value: d }); page['#pm-date'].fire('change');
  assert.equal(page['#pm-count'].textContent, 'Permissions this month: 1 of 2 free');
  assert.equal(page['#pm-warn'].textContent, '');
  server.pm.push({ id: 2, employee_id: 'me', att_date: d, from: '12:00', to: '13:00', minutes: 60, reason: 'b', status: 'pending', created_at: created(2) });
  await open();
  Object.assign(page['#pm-date'], { value: d }); page['#pm-date'].fire('change');
  assert.equal(page['#pm-count'].textContent, 'Permissions this month: 2 of 2 free');
  assert.equal(page['#pm-warn'].textContent, 'This permission will cost half a day.');
});

test('AM-06 Cancel calls the matching cancel RPC; a server refusal shows its own text (overlap), and invalid_input a plain refusal', async () => {
  await open();
  const cancel = page['#more-table tbody'].all().find((b) => b.tag === 'button' && /Cancel on-duty/.test(b.attrs['aria-label']));
  cancel.click(); await flush(); await flush();
  assert.deepEqual(calls('cancel_od')[0][1], { p_id: 1 });
  Object.assign(page['#od-date'], { value: workday(1, 1) }); Object.assign(page['#od-from'], { value: '10:00' }); Object.assign(page['#od-to'], { value: '16:00' }); Object.assign(page['#od-place'], { value: 'S' }); Object.assign(page['#od-reason'], { value: 'R' });
  server.fail = 'overlap';
  await send('#od-form');
  assert.match(page['#alert'].textContent, /already have/);
  server.fail = 'invalid_input';
  await send('#od-form');
  assert.match(page['#alert'].textContent, /on-duty request was not accepted/);
});

test('AM-07 holiday work shows in My requests with what the person reads, no Cancel, and only my own', async () => {
  const w = (o) => ({ id: 9, employee_id: 'me', att_date: day(-3), status: 'pending', reason: null, earns: true, created_at: created(5), check_in: day(-3) + 'T03:30:00Z', lunch_start: null, lunch_end: null, check_out: day(-3) + 'T12:30:00Z', ...o });
  server.hw = [w(), w({ id: 10, employee_id: 'other' }), w({ id: 11, att_date: day(-4), status: 'rejected', reason: 'Not on the roster', created_at: created(6) })];
  await open();
  const rows = page['#more-table tbody'].kids.map((r) => r.text());
  assert.equal(rows.filter((r) => /Holiday work/.test(r)).length, 2, 'the other person\'s request is not listed');
  assert.ok(rows.some((r) => /Holiday work: in 9:00 AM, out 6:00 PM.*Waiting for HR/.test(r)));
  assert.ok(rows.some((r) => /Not approved: Not on the roster/.test(r)));
  assert.equal(page['#more-table tbody'].all().some((b) => b.tag === 'button' && /holiday work/.test(b.attrs['aria-label'] ?? '')), false);
});

test('AM-08 the permission form refuses a Sunday and a company holiday before sending anything', async () => {
  const sunday = [1, 2, 3, 4, 5, 6, 7].map(day).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0);
  STATE.holidays = new Set([workday(2, 1)]);
  await open();
  for (const d of [sunday, workday(2, 1)]) {
    Object.assign(page['#pm-date'], { value: d }); Object.assign(page['#pm-from'], { value: '10:00' }); Object.assign(page['#pm-to'], { value: '11:00' }); Object.assign(page['#pm-reason'], { value: 'Bank' });
    await send('#pm-form');
  }
  assert.equal(calls('request_permission').length, 0);
  assert.match(page['#alert'].textContent, /Sunday or a company holiday/);
});

test('AM-09 the overtime form is for HR only: the switch makes overtime, labourers, supervisors and staff have no typed form', async () => {
  for (const [role, type, shown] of [['employee', 'staff', false], ['supervisor', 'staff', false], ['employee', 'labour', false], ['hr', 'staff', true]]) {
    STATE.me = { id: 'me', role, worker_type: type };
    await open();
    assert.equal(page['#ot-form'].hidden, !shown, `${role} ${type}`);
  }
});

test('AM-10 a waiting overtime entry made by the switch (auto) has no Cancel; a waiting typed one keeps it', async () => {
  const base = { employee_id: 'me', att_date: day(-1), from: '18:30', to: '20:00', minutes: 90, status: 'pending', decided_by_name: null };
  server.ot = [{ ...base, id: 11, auto: true, note: 'Recorded automatically from the switch', created_at: created(5) }, { ...base, id: 12, auto: false, note: 'Slab', created_at: created(4) }];
  await open();
  const cancels = page['#more-table tbody'].all().filter((b) => b.tag === 'button' && /Cancel overtime/.test(b.attrs['aria-label']));
  assert.equal(cancels.length, 1, 'only the typed entry');
  cancels[0].click(); await flush(); await flush();
  assert.deepEqual(calls('cancel_overtime')[0][1], { p_id: 12 });
});

test('AM-R2 an OD with no From or To, or To after 6:30 PM, sends nothing and says what to fix; the page asks for both times', async () => {
  await open();
  const fillOd = (from, to) => { Object.assign(page['#od-date'], { value: workday(1, 1) }); Object.assign(page['#od-from'], { value: from }); Object.assign(page['#od-to'], { value: to }); Object.assign(page['#od-place'], { value: 'S' }); Object.assign(page['#od-reason'], { value: 'R' }); };
  fillOd('', '16:00');
  await send('#od-form');
  assert.match(page['#alert'].textContent, /From/);
  fillOd('10:00', '19:00');
  await send('#od-form');
  assert.match(page['#alert'].textContent, /6:30 PM/);
  assert.equal(calls('request_od').length, 0);
  const html = (await import('node:fs')).readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<label class="field"><span>From<\/span><input id="od-from" type="time" required><\/label>/);
  assert.match(html, /<label class="field"><span>To \(6:30 PM at the latest\)<\/span><input id="od-to" type="time" required max="18:30"><\/label>/);
});
