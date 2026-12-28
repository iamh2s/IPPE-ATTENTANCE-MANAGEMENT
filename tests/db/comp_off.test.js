// get_comp_off (SQL) must agree with compOffBalance (JS) on one shared fixture. docs/CONTRACT.md sections 6 and 10.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, row, addDays, sundayOnOrBefore } from './harness.js';
import { compOffBalance, isSunday } from '../../js/report.js';

// Sundays: 2026-11-01, 11-08, 11-15, 11-22, 11-29, 12-06, 12-13. Checked below.
const FIXTURE = [
  ['2026-11-01', 'P'], //   Sunday worked: earns
  ['2026-11-08', 'OD'], //  Sunday on duty: earns
  ['2026-11-15', 'HOL'], // Sunday company leave: does not earn
  ['2026-11-22', 'A'], //   Sunday absent: does not earn
  ['2026-11-29', 'WFH'], // Sunday work from home (present_value 1): earns
  ['2026-12-06', 'HL'], //  Sunday half day (present_value 0.5 > 0): earns, per contract
  ['2026-12-13', 'CO'], //  Sunday comp-off: used, does not earn
  ['2026-11-02', 'P'], //   Monday worked: nothing
  ['2026-11-03', 'CO'], //  used
  ['2026-11-04', 'CO'], //  used
  ['2026-11-05', 'PERM'],
  ['2026-11-06', 'SL'],
];

const codesOf = (db) => db.sql(`select code, present_value, is_comp_off, active from public.status_codes`);
const recordsOf = (db, emp) => db.attendanceOf(emp);
const balanceRpc = async (w, who, emp) => {
  const rows = await w.db.rpc(who, 'get_comp_off', emp ? { p_employee: emp.id } : {});
  return rows;
};
const plain = ({ earned, used, balance }) => ({ earned: Number(earned), used: Number(used), balance: Number(balance) });

test('fixture dates are Sundays where the comments say so', () => {
  for (const d of ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13']) assert.equal(isSunday(d), true, d);
  assert.equal(isSunday('2026-11-02'), false);
});

describe('get_comp_off agrees with compOffBalance', { skip: SKIP }, () => {
  test('on the shared fixture: earned 4, used 3, balance 1 in both', async (t) => {
    const w = await world(t);
    for (const [d, s] of FIXTURE) await w.db.seedAttendance(w.e1, d, s);
    const js = compOffBalance(await recordsOf(w.db, w.e1), await codesOf(w.db));
    assert.deepEqual(js, { earned: 4, used: 3, balance: 1 });
    const [sql] = await balanceRpc(w, w.e1);
    assert.equal(sql.employee_id, w.e1.id);
    assert.deepEqual(plain(sql), js);
  });

  test('a balance that is negative is negative in both', async (t) => {
    const w = await world(t);
    for (const [d, s] of [['2026-11-01', 'P'], ['2026-11-03', 'CO'], ['2026-11-04', 'CO'], ['2026-11-05', 'CO']]) await w.db.seedAttendance(w.e2, d, s);
    const js = compOffBalance(await recordsOf(w.db, w.e2), await codesOf(w.db));
    assert.equal(js.balance, -2);
    assert.deepEqual(plain((await balanceRpc(w, w.e2, w.e2))[0]), js);
  });

  test('no rows at all is {0, 0, 0} in both', async (t) => {
    const w = await world(t);
    const [sql] = await balanceRpc(w, w.e1, w.e1);
    assert.deepEqual(plain(sql), { earned: 0, used: 0, balance: 0 });
    assert.deepEqual(compOffBalance([], await codesOf(w.db)), { earned: 0, used: 0, balance: 0 });
  });

  test('a code HR marks as comp-off counts as used in both (the rule follows the flag, not the name CO)', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'OFF', label: 'Day off in lieu', is_comp_off: true } });
    for (const [d, s] of [['2026-11-01', 'P'], ['2026-11-08', 'P'], ['2026-11-03', 'OFF'], ['2026-11-04', 'CO']]) await w.db.seedAttendance(w.e1, d, s);
    const js = compOffBalance(await recordsOf(w.db, w.e1), await codesOf(w.db));
    assert.deepEqual(js, { earned: 2, used: 2, balance: 0 });
    assert.deepEqual(plain((await balanceRpc(w, w.e1, w.e1))[0]), js);
  });

  test('a code whose present_value HR changes to 0 stops earning in both', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-11-01', 'OD');
    await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'OD', present_value: 0 } });
    const js = compOffBalance(await recordsOf(w.db, w.e1), await codesOf(w.db));
    assert.equal(js.earned, 0);
    assert.deepEqual(plain((await balanceRpc(w, w.e1, w.e1))[0]), js);
  });

  test('a deactivated code still counts for rows already saved, in both', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-11-01', 'P');
    await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'P', active: false } });
    const js = compOffBalance(await recordsOf(w.db, w.e1), await codesOf(w.db));
    assert.equal(js.earned, 1);
    assert.deepEqual(plain((await balanceRpc(w, w.e1, w.e1))[0]), js);
  });

  test('the answer does not depend on the database session time zone (a Sunday is a Sunday)', async (t) => {
    const w = await world(t);
    for (const [d, s] of FIXTURE) await w.db.seedAttendance(w.e1, d, s);
    for (const tz of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      const r = await w.db.as(w.e1, async (tx) => {
        await tx.sql(`set local time zone '${tz}'`);
        return (await tx.sql(`select public.get_comp_off() as r`))[0].r;
      });
      assert.deepEqual(plain(r[0]), { earned: 4, used: 3, balance: 1 }, tz);
    }
  });
});

describe('get_comp_off visibility', { skip: SKIP }, () => {
  const seed = async (w) => {
    await w.db.seedAttendance(w.e1, '2026-11-01', 'P');
    await w.db.seedAttendance(w.e4, '2026-11-01', 'P');
    await w.db.seedAttendance(w.free, '2026-11-01', 'P');
  };
  const ids = (rows) => rows.map((r) => r.employee_id).sort();

  test('an employee gets one entry: their own', async (t) => {
    const w = await world(t);
    await seed(w);
    const rows = await balanceRpc(w, w.e1);
    assert.deepEqual(ids(rows), [w.e1.id]);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['balance', 'earned', 'employee_id', 'used']);
  });

  test('an employee cannot ask for someone else (error or nothing, never their data)', async (t) => {
    const w = await world(t);
    await seed(w);
    const r = await balanceRpc(w, w.e1, w.e4).then((x) => x, (e) => e.message);
    assert.ok(r === 'forbidden' || (Array.isArray(r) && r.length === 0), `got ${JSON.stringify(r)}`);
  });

  test('a supervisor gets self and team, not other teams', async (t) => {
    const w = await world(t);
    await seed(w);
    const rows = await balanceRpc(w, w.sup);
    assert.deepEqual(ids(rows), [w.sup.id, w.e1.id, w.e2.id, w.wfh.id, w.off.id].sort());
    await rejectsWith(balanceRpc(w, w.sup, w.e4), 'forbidden');
    assert.equal((await balanceRpc(w, w.sup, w.e1)).length, 1);
  });

  test('HR gets everyone, and p_employee picks one', async (t) => {
    const w = await world(t);
    await seed(w);
    const all = await balanceRpc(w, w.hr);
    const total = (await w.db.sql(`select count(*)::int as n from public.profiles`))[0].n;
    assert.equal(all.length, total);
    assert.equal(plain(all.find((r) => r.employee_id === w.e4.id)).earned, 1);
    assert.equal(plain(all.find((r) => r.employee_id === w.e2.id)).earned, 0);
    assert.deepEqual(ids(await balanceRpc(w, w.hr, w.e4)), [w.e4.id]);
  });

  test('not_registered, inactive and anon', async (t) => {
    const w = await world(t);
    await rejectsWith(balanceRpc(w, w.stranger), 'not_registered');
    await rejectsWith(balanceRpc(w, w.off), 'inactive');
    await denied(balanceRpc(w, 'anon'));
  });

  test('saving through save_day (not just seeding) moves the balance: Sunday P earns, a later CO uses it', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const sunday = sundayOnOrBefore(today);
    const monday = addDays(sunday, -6);
    // A Sunday from private.sunday_rule_from() (2026-12-18) earns for labourers only: use one, or the test breaks with the date.
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.e1.id]);
    await w.db.rpc(w.hr, 'save_day', { p_date: sunday, p_rows: [row(w.e1, 'P')] });
    assert.deepEqual(plain((await balanceRpc(w, w.e1))[0]), { earned: 1, used: 0, balance: 1 });
    await w.db.rpc(w.hr, 'save_day', { p_date: monday, p_rows: [row(w.e1, 'CO')] });
    assert.deepEqual(plain((await balanceRpc(w, w.e1))[0]), { earned: 1, used: 1, balance: 0 });
    await w.db.rpc(w.hr, 'save_day', { p_date: sunday, p_rows: [row(w.e1, 'HOL')] }); // corrected to company leave
    assert.deepEqual(plain((await balanceRpc(w, w.e1))[0]), { earned: 0, used: 1, balance: -1 });
  });
});
