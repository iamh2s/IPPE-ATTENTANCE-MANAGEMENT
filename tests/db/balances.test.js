// Slice P (Friday): leave balances, EL, HR adjustments, and the balance limits on an employee's own leave request.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, row } from './harness.js';

const NOW = '2026-12-16T13:00:00Z'; // Wednesday 18:30 India
const at = (w, fn) => w.db.withClock(NOW, fn);
const set = (w, who, cols) => w.db.sql(`update public.profiles set ${Object.keys(cols).map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`,
  [who.id, ...Object.values(cols)]);
const balance = async (w, who, year = 2026, as = w.hr) => (await at(w, () => w.db.rpc(as, 'get_leave_balance', { p_employee: who.id, p_year: year })))[0];
const nums = (part) => Object.fromEntries(Object.entries(part).map(([k, v]) => [k, typeof v === 'string' && /^-?[\d.]+$/.test(v) ? Number(v) : v]));
const adjust = (w, who, p) => at(w, () => w.db.rpc(who, 'adjust_leave', { p }));
const leave = (w, who, p) => at(w, () => w.db.rpc(who, 'request_leave', { p: { reason: 'Family', ...p } }));

describe('leave balances (slice P)', { skip: SKIP }, () => {
  test('allowance + adjustments - marks of the calendar year; HL is 0.5 CL; EL for staff once unlocked; comp-off all time', async (t) => {
    const w = await world(t);
    await set(w, w.e1, { doj: '2025-12-10' }); // EL unlocks 2026-12-11
    for (const [d, c] of [['2026-03-02', 'CL'], ['2026-03-03', 'CL'], ['2026-03-04', 'HL'], ['2026-04-01', 'SL'], ['2026-12-14', 'EL'],
      ['2025-12-29', 'CL'], ['2027-01-04', 'CL']]) await w.db.seedAttendance(w.e1, d, c);
    await adjust(w, w.hr, { employee_id: w.e1.id, code: 'CL', days: 1, reason: 'Joining month' });
    await adjust(w, w.hr, { employee_id: w.e1.id, code: 'SL', days: -0.5, reason: 'Correction' });
    const b = await balance(w, w.e1);
    assert.equal(b.year, 2026);
    assert.deepEqual(nums(b.cl), { allowance: 12, adjusted: 1, used: 2.5, balance: 10.5 });
    assert.deepEqual(nums(b.sl), { allowance: 9, adjusted: -0.5, used: 1, balance: 7.5 });
    assert.deepEqual(nums(b.el), { eligible: true, unlocks_on: '2026-12-11', allowance: 15, adjusted: 0, used: 1, balance: 14 });
    assert.deepEqual(nums(b.co), { earned: 0, used: 0, balance: 0 });
    assert.deepEqual(b.adjustments.map((a) => [a.code, Number(a.days), a.reason, a.created_by_name]),
      [['CL', 1, 'Joining month', 'Hana HR'], ['SL', -0.5, 'Correction', 'Hana HR']]);
  });

  test('joining in the year on or after the P go-live: CL 1 and SL 0.75 a counted month, rounded to a half day; earlier joiners and no doj: the full year', async (t) => {
    const w = await world(t);
    await set(w, w.e1, { doj: '2027-03-03' }); // March counts: 10 months
    await set(w, w.e2, { doj: '2027-03-04' }); // from April: 9 months
    await set(w, w.wfh, { doj: '2026-06-10' }); // before the go-live
    const part = async (who, year, code) => nums((await balance(w, who, year))[code]).allowance;
    assert.deepEqual([await part(w.e1, 2027, 'cl'), await part(w.e1, 2027, 'sl')], [10, 7.5]);
    assert.deepEqual([await part(w.e2, 2027, 'cl'), await part(w.e2, 2027, 'sl')], [9, 7]); // 6.75 rounds to 7
    assert.deepEqual([await part(w.e1, 2026, 'cl'), await part(w.e1, 2028, 'cl')], [0, 12]); // before joining; a later year
    assert.deepEqual([await part(w.wfh, 2026, 'cl'), await part(w.wfh, 2026, 'sl'), await part(w.free, 2026, 'sl')], [12, 9, 9]);
  });

  test('EL: none for a labourer, 15 for a labour-type supervisor; locked until the day after the first anniversary, full in that year', async (t) => {
    const w = await world(t);
    await set(w, w.e2, { worker_type: 'labour', doj: '2020-01-01' });
    await set(w, w.sup, { worker_type: 'labour', doj: '2020-01-01' });
    await set(w, w.e1, { doj: '2026-01-05' });
    assert.deepEqual(nums((await balance(w, w.e2)).el), { eligible: false, unlocks_on: '2021-01-02', allowance: 0, adjusted: 0, used: 0, balance: 0 });
    assert.equal(nums((await balance(w, w.sup)).el).allowance, 15);
    assert.deepEqual([nums((await balance(w, w.e1)).el).allowance, (await balance(w, w.e1)).el.unlocks_on], [0, '2027-01-06']);
    assert.equal(nums((await balance(w, w.e1, 2027)).el).allowance, 15);
  });

  test('visibility: own; a supervisor also the team; HR all; someone else is forbidden; a year outside 2020..2100 is invalid_input', async (t) => {
    const w = await world(t);
    const ids = async (who) => (await at(w, () => w.db.rpc(who, 'get_leave_balance', {}))).map((r) => r.employee_id).sort();
    assert.deepEqual(await ids(w.e1), [w.e1.id]);
    assert.ok((await ids(w.sup)).includes(w.e2.id) && !(await ids(w.sup)).includes(w.e4.id));
    await rejectsWith(at(w, () => w.db.rpc(w.e1, 'get_leave_balance', { p_employee: w.e2.id })), 'forbidden');
    await rejectsWith(at(w, () => w.db.rpc(w.hr, 'get_leave_balance', { p_year: 1999 })), 'invalid_input');
  });
});

describe('HR adjustments', { skip: SKIP }, () => {
  test('HR only; CL, SL, EL or CO; a non-zero multiple of 0.5; a plain reason; audited; a CO adjustment changes comp-off', async (t) => {
    const w = await world(t);
    for (const who of [w.sup, w.e1]) await rejectsWith(adjust(w, who, { employee_id: w.e1.id, code: 'CL', days: 1, reason: 'x' }), 'forbidden');
    for (const bad of [{ code: 'LOP' }, { days: 0 }, { days: 0.25 }, { days: 0.45 }, { days: 32 }, { reason: '' }, { reason: 'a\nb' },
      { employee_id: '00000000-0000-0000-0000-000000000000' }, { leave_year: 1999 }]) {
      await rejectsWith(adjust(w, w.hr, { employee_id: w.e1.id, code: 'CL', days: 1, reason: 'Joining month', ...bad }), 'invalid_input');
    }
    const a = await adjust(w, w.hr, { employee_id: w.e1.id, code: 'CO', days: 1.5, reason: 'Worked the stock count' });
    assert.deepEqual([a.code, Number(a.days), a.leave_year], ['CO', 1.5, 2026]);
    assert.equal(Number((await w.db.rpc(w.hr, 'get_comp_off', { p_employee: w.e1.id }))[0].earned), 1.5);
    const [log] = await w.db.auditFor(w.e1, 'leave_adjust');
    assert.equal(log.changed_by, w.hr.id);
    assert.deepEqual(JSON.parse(log.new_value), { code: 'CO', days: 1.5, leave_year: 2026, reason: 'Worked the stock count' });
  });

  test('nobody adjusts their own balance: HR adjusting themselves is forbidden and nothing is written; another HR may', async (t) => {
    const w = await world(t);
    await rejectsWith(adjust(w, w.hr, { employee_id: w.hr.id, code: 'CL', days: 1, reason: 'Myself' }), 'forbidden');
    assert.deepEqual(await w.db.sql('select count(*)::int as n from public.leave_adjustments'), [{ n: 0 }]);
    assert.deepEqual(await w.db.auditFor(w.hr, 'leave_adjust'), []);
    assert.equal(Number((await adjust(w, w.hr2, { employee_id: w.hr.id, code: 'CL', days: 1, reason: 'Joining month' })).days), 1);
  });
});

describe('the balance limits', { skip: SKIP }, () => {
  test('save_day: EL for a labourer is el_not_allowed; HR may mark CL beyond the balance', async (t) => {
    const w = await world(t);
    await set(w, w.e2, { worker_type: 'labour' });
    const save = (rows) => at(w, () => w.db.rpc(w.hr, 'save_day', { p_date: '2026-12-15', p_rows: rows }));
    await rejectsWith(save([row(w.e2, 'EL')]), 'el_not_allowed');
    await w.db.sql(`insert into public.leave_adjustments (employee_id, leave_year, code, days, reason, created_by) values ($1, 2026, 'CL', -12, 'test', $2)`, [w.e1.id, w.hr.id]);
    assert.equal((await save([row(w.e1, 'CL'), row(w.e2, 'CL')])).saved, 2);
  });

  test('request_leave: EL refused for a labourer and before it unlocks; beyond the balance (waiting requests count) is no_balance; LOP never', async (t) => {
    const w = await world(t);
    await set(w, w.e2, { worker_type: 'labour' });
    await set(w, w.e1, { doj: '2026-01-05' });
    await rejectsWith(leave(w, w.e2, { code: 'EL', from_date: '2026-12-17', to_date: '2026-12-17' }), 'el_not_allowed');
    await rejectsWith(leave(w, w.e1, { code: 'EL', from_date: '2026-12-17', to_date: '2026-12-17' }), 'el_locked');
    await w.db.sql(`insert into public.leave_adjustments (employee_id, leave_year, code, days, reason, created_by) values ($1, 2026, 'CL', -10.5, 'test', $2)`, [w.e1.id, w.hr.id]);
    await rejectsWith(leave(w, w.e1, { code: 'CL', from_date: '2026-12-17', to_date: '2026-12-18' }), 'no_balance'); // 2 days, 1.5 left
    assert.equal((await leave(w, w.e1, { code: 'CL', from_date: '2026-12-17', to_date: '2026-12-17' })).status, 'pending');
    await rejectsWith(leave(w, w.e1, { code: 'CL', from_date: '2026-12-18', to_date: '2026-12-18' }), 'no_balance'); // 1 waiting + 1 > 1.5
    assert.equal((await leave(w, w.e1, { code: 'HL', from_date: '2026-12-18', to_date: '2026-12-18' })).status, 'pending'); // 0.5 CL fits
    assert.equal((await leave(w, w.e1, { code: 'LOP', from_date: '2026-12-21', to_date: '2026-12-22' })).status, 'pending');
    await rejectsWith(leave(w, w.e2, { code: 'CL', from_date: '2026-12-31', to_date: '2027-01-01' }), 'invalid_input'); // one leave year per request
    await set(w, w.e1, { doj: '2025-01-05' });
    assert.equal((await leave(w, w.e1, { code: 'EL', from_date: '2026-12-23', to_date: '2026-12-23' })).status, 'pending');
  });

  test('WFH never blocks or changes leave: a WFH-allowed person asks for CL like anyone, and WFH days use no balance', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.wfh, '2026-12-14', 'WFH');
    assert.equal((await leave(w, w.wfh, { code: 'CL', from_date: '2026-12-17', to_date: '2026-12-17' })).status, 'pending');
    assert.equal(nums((await balance(w, w.wfh)).cl).balance, 12);
  });

  test('decide_leave: approving EL for a labourer is el_not_allowed and nothing is written', async (t) => {
    const w = await world(t);
    const r = await leave(w, w.e2, { code: 'EL', from_date: '2026-12-17', to_date: '2026-12-17' });
    await set(w, w.e2, { worker_type: 'labour' });
    await rejectsWith(at(w, () => w.db.rpc(w.hr, 'decide_leave', { p_id: r.id, p_approve: true })), 'el_not_allowed');
    assert.deepEqual(await w.db.attendanceOf(w.e2), []);
  });
});
