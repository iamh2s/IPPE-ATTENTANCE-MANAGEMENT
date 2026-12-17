// Slice F, holidays: public.holidays, get_holidays, upsert_holiday, delete_holiday and "a holiday works like a Sunday".
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, denied, SKIP, SCHEMA_FILE, addDays } from './harness.js';

// 2026-12-16 is a Wednesday and "today". 2026-12-17 is a Thursday, 2026-12-20 a Sunday.
const TODAY = '2026-12-16';
const NOW = '2026-12-16T13:00:00Z';
const THU = '2026-12-17';
const SUN = '2026-12-20';
const at = (w, iso, fn) => w.db.withClock(iso, fn);
const put = (w, who, holiday_date, name = 'Pongal') => at(w, NOW, () => w.db.rpc(who, 'upsert_holiday', { p: { holiday_date, name } }));
const del = (w, who, d) => at(w, NOW, () => w.db.rpc(who, 'delete_holiday', { p_date: d }));
const get = (w, who, from = '2026-06-01', to = '2027-05-31') => at(w, NOW, () => w.db.rpc(who, 'get_holidays', { p_from: from, p_to: to }));
const audit = (w) => w.db.sql(`select changed_by, employee_id, att_date::text, old_value, new_value from public.attendance_audit where action = 'holiday_change' order by id`);
const count = (w) => w.db.sql(`select count(*)::int as n from public.holidays`).then((r) => r[0].n);

describe('get_holidays', { skip: SKIP }, () => {
  test('every role reads the list; the reply is a date-ordered array of {holiday_date, name}', async (t) => {
    const w = await world(t);
    await put(w, w.hr, '2026-12-25', 'Christmas');
    await put(w, w.hr, THU, 'Company day');
    for (const who of [w.hr, w.sup, w.e1, w.free]) {
      const rows = await get(w, who);
      assert.deepEqual(rows, [{ holiday_date: THU, name: 'Company day' }, { holiday_date: '2026-12-25', name: 'Christmas' }]);
    }
  });

  test('the range is respected (both ends included); an empty range is an empty array', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU);
    await put(w, w.hr, '2026-12-25', 'Christmas');
    assert.deepEqual((await get(w, w.e1, THU, THU)).map((r) => r.holiday_date), [THU]);
    assert.deepEqual((await get(w, w.e1, THU, '2026-12-25')).map((r) => r.holiday_date), [THU, '2026-12-25']);
    assert.deepEqual(await get(w, w.e1, '2026-12-18', '2026-12-24'), []);
  });

  test('bad ranges: null is invalid_input, reversed or over a year is range_too_large', async (t) => {
    const w = await world(t);
    await rejectsWith(get(w, w.e1, null, '2026-12-31'), 'invalid_input');
    await rejectsWith(get(w, w.e1, '2026-12-31', null), 'invalid_input');
    await rejectsWith(get(w, w.e1, '2026-12-31', '2026-12-01'), 'range_too_large');
    await rejectsWith(get(w, w.e1, '2024-01-01', '2026-12-31'), 'range_too_large');
  });

  test('unregistered and deactivated people are refused; reads use the read budget (the 61st is rate_limited)', async (t) => {
    const w = await world(t);
    await rejectsWith(get(w, w.stranger), 'not_registered');
    await rejectsWith(get(w, w.off), 'inactive');
    for (let i = 0; i < 60; i++) await get(w, w.e1);
    await rejectsWith(get(w, w.e1), 'rate_limited');
  });
});

describe('upsert_holiday and delete_holiday', { skip: SKIP }, () => {
  test('HR adds a holiday; the reply is {holiday_date, name}; the name is trimmed', async (t) => {
    const w = await world(t);
    assert.deepEqual(await put(w, w.hr, THU, '  Founders day  '), { holiday_date: THU, name: 'Founders day' });
    assert.equal(await count(w), 1);
    const [r] = await w.db.sql(`select created_by, created_at is not null as has_time from public.holidays`);
    assert.deepEqual(r, { created_by: w.hr.id, has_time: true });
  });

  test('the same date again renames it instead of adding another', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU, 'Old name');
    await put(w, w.hr2, THU, 'New name');
    assert.deepEqual(await get(w, w.e1), [{ holiday_date: THU, name: 'New name' }]);
    assert.equal(await count(w), 1);
  });

  test('only HR changes the list: supervisors and employees are forbidden, and nothing changes', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU);
    for (const who of [w.sup, w.e1, w.free]) {
      await rejectsWith(put(w, who, '2026-12-25'), 'forbidden');
      await rejectsWith(del(w, who, THU), 'forbidden');
    }
    assert.deepEqual((await get(w, w.hr)).map((r) => r.holiday_date), [THU]);
    await rejectsWith(put(w, w.stranger, '2026-12-25'), 'not_registered');
    await rejectsWith(put(w, w.off, '2026-12-25'), 'inactive');
  });

  test('delete removes the holiday; an unknown date is invalid_input', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU);
    await del(w, w.hr, THU);
    assert.deepEqual(await get(w, w.hr), []);
    await rejectsWith(del(w, w.hr, THU), 'invalid_input');
    await rejectsWith(del(w, w.hr, null), 'invalid_input');
  });

  test('invalid input: not an object, bad or missing date, bad name', async (t) => {
    const w = await world(t);
    await rejectsWith(w.db.rpc(w.hr, 'upsert_holiday', { p: [1] }), 'invalid_input');
    const bad = [{}, { name: 'X' }, { holiday_date: THU }, { holiday_date: THU, name: '' }, { holiday_date: THU, name: '   ' }, { holiday_date: THU, name: null },
      { holiday_date: THU, name: 'x'.repeat(61) }, { holiday_date: '17/12/2026', name: 'X' }, { holiday_date: '2026-02-30', name: 'X' }, { holiday_date: null, name: 'X' }];
    for (const p of bad) await rejectsWith(at(w, NOW, () => w.db.rpc(w.hr, 'upsert_holiday', { p })), 'invalid_input');
    assert.equal(await put(w, w.hr, THU, 'x'.repeat(60)).then((r) => r.name.length), 60);
    assert.equal(await count(w), 1);
  });

  test('the date must be within a year back and two years ahead of today', async (t) => {
    const w = await world(t);
    for (const d of [addDays(TODAY, -366), TODAY, addDays(TODAY, 731)]) await put(w, w.hr, d);
    for (const d of [addDays(TODAY, -367), addDays(TODAY, 732), '1999-01-01']) await rejectsWith(put(w, w.hr, d), 'invalid_input');
    assert.equal(await count(w), 3);
  });

  test('the name is plain text: newline, tab, U+202E and U+200B are refused; Tamil passes', async (t) => {
    const w = await world(t);
    for (const ch of ['\n', '\t', '\u202e', '\u200b']) await rejectsWith(put(w, w.hr, THU, `ab${ch}cd`), 'invalid_input');
    assert.equal(await count(w), 0);
    assert.equal((await put(w, w.hr, THU, 'பொங்கல்')).name, 'பொங்கல்');
  });

  test('writes use the write budget: the 31st in a minute is rate_limited', async (t) => {
    const w = await world(t);
    for (let i = 0; i < 30; i++) await put(w, w.hr, THU);
    await rejectsWith(put(w, w.hr, THU), 'rate_limited');
  });

  test('the audit: add, rename and delete each leave one holiday_change row; a no-op rename leaves none', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU, 'A');
    await put(w, w.hr, THU, 'A');           // same name: nothing changed
    await put(w, w.hr2, THU, 'B');
    await del(w, w.hr, THU);
    const rows = await audit(w);
    assert.deepEqual(rows.map((r) => [r.changed_by, r.employee_id, r.att_date, r.old_value, r.new_value]), [
      [w.hr.id, null, THU, null, 'A'],
      [w.hr2.id, null, THU, 'A', 'B'],
      [w.hr.id, null, THU, 'B', null],
    ]);
  });
});

describe('a holiday works like a Sunday', { skip: SKIP }, () => {
  const marks = (w, emp) => w.db.sql(`select att_date::text, status from public.attendance where employee_id = $1 order by att_date`, [emp.id]);
  const earned = async (w, emp) => (await w.db.rpc(w.hr, 'get_comp_off', { p_employee: emp.id }))[0].earned;

  test('check_in on a holiday keeps the times and marks nothing; the next day is marked as usual', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU, 'Holiday');
    const r = await at(w, '2026-12-17T04:00:00Z', () => w.db.rpc(w.e1, 'check_in'));
    assert.equal(r.att_date, THU);
    assert.deepEqual(await marks(w, w.e1), []);
    await at(w, '2026-12-18T04:00:00Z', () => w.db.rpc(w.e1, 'check_in'));
    assert.deepEqual(await marks(w, w.e1), [{ att_date: '2026-12-18', status: 'P' }]);
  });

  test('a check-in on a day that is not yet a holiday keeps its P if the holiday is added later', async (t) => {
    const w = await world(t);
    await at(w, '2026-12-17T04:00:00Z', () => w.db.rpc(w.e1, 'check_in'));
    await put(w, w.hr, THU);
    assert.deepEqual(await marks(w, w.e1), [{ att_date: THU, status: 'P' }]);
  });

  test('an approved forgotten check-in on a holiday marks nothing', async (t) => {
    const w = await world(t);
    await put(w, w.hr, '2026-12-15', 'Holiday'); // a Tuesday
    const r = await at(w, NOW, () => w.db.rpc(w.e1, 'request_correction', { p: { att_date: '2026-12-15', field: 'check_in', time: '09:30', reason: 'Forgot' } }));
    await at(w, NOW, () => w.db.rpc(w.hr, 'decide_correction', { p_id: r.id, p_approve: true }));
    assert.equal((await w.db.sql(`select count(*)::int as n from public.checkins`))[0].n, 1);
    assert.deepEqual(await marks(w, w.e1), []);
  });

  test('working a holiday (P or OD) earns 1 comp-off each, like a Sunday; other codes earn none', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU);
    await w.db.seedAttendance(w.e1, THU, 'P');
    await w.db.seedAttendance(w.e2, THU, 'OD');
    await w.db.seedAttendance(w.e4, THU, 'A');
    assert.deepEqual([await earned(w, w.e1), await earned(w, w.e2), await earned(w, w.e4)], [1, 1, 0]);
  });

  test('a P on an ordinary weekday earns nothing; removing the holiday takes the comp-off back', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-15', 'P');
    assert.equal(await earned(w, w.e1), 0);
    await put(w, w.hr, THU);
    await w.db.seedAttendance(w.e1, THU, 'P');
    assert.equal(await earned(w, w.e1), 1);
    await del(w, w.hr, THU);
    assert.equal(await earned(w, w.e1), 0);
  });

  test('a holiday on a Sunday earns once, not twice, and Sundays still earn without any holiday (for a labourer, since 2026-12-18)', async (t) => {
    const w = await world(t);
    // From 2026-12-18 a Sunday earns for labourers only (docs/orders/2026-12-17.md); a holiday on a Sunday earns for everyone.
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.e2.id]);
    await w.db.seedAttendance(w.e2, SUN, 'P');
    assert.equal(await earned(w, w.e2), 1);
    await put(w, w.hr, SUN, 'Sunday holiday');
    await w.db.seedAttendance(w.e1, SUN, 'P');
    assert.deepEqual([await earned(w, w.e1), await earned(w, w.e2)], [1, 1]);
  });

  test('the balance is earned minus used: a holiday worked and a CO taken', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU);
    await w.db.seedAttendance(w.e1, THU, 'P');
    await w.db.seedAttendance(w.e1, '2026-12-18', 'CO');
    assert.deepEqual(await w.db.rpc(w.hr, 'get_comp_off', { p_employee: w.e1.id }), [{ employee_id: w.e1.id, earned: 1, used: 1, balance: 0 }]);
  });
});

describe('holidays table, grants and re-running', { skip: SKIP }, () => {
  test('nobody reads or writes the table directly; anon cannot call the RPCs', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU);
    for (const who of ['anon', w.e1, w.sup, w.hr]) {
      await denied(w.db.query(who, `select * from public.holidays`));
      for (const sql of [`insert into public.holidays (holiday_date, name) values ('2026-12-30', 'X') returning *`, `update public.holidays set name = 'X' returning *`, `delete from public.holidays returning *`]) {
        let touched = 0;
        try { touched = (await w.db.query(who, sql)).length; } catch (e) { assert.equal(e.code, '42501'); }
        assert.equal(touched, 0);
      }
    }
    assert.deepEqual(await get(w, w.e1), [{ holiday_date: THU, name: 'Pongal' }]);
    await denied(w.db.rpc('anon', 'get_holidays', { p_from: '2026-06-01', p_to: '2026-12-31' }));
    await denied(w.db.rpc('anon', 'upsert_holiday', { p: { holiday_date: THU, name: 'X' } }));
    await denied(w.db.rpc('anon', 'delete_holiday', { p_date: THU }));
  });

  test('the table refuses bad rows even from the SQL editor: a second row for a date, a blank or long name', async (t) => {
    const w = await world(t);
    const ins = (d, name) => w.db.sql(`insert into public.holidays (holiday_date, name) values ($1, $2)`, [d, name]);
    await ins(THU, 'A');
    await assert.rejects(ins(THU, 'B'), { code: '23505' });
    for (const name of ['', ' x', 'x'.repeat(61)]) await assert.rejects(ins('2026-12-30', name), { code: '23514' });
  });

  test('holidays is in the backup role\'s read grant', async (t) => {
    const w = await world(t);
    const [r] = await w.db.sql(`select has_table_privilege('backup_reader', 'public.holidays', 'select') as s, has_table_privilege('backup_reader', 'public.holidays', 'insert') as i`);
    assert.deepEqual(r, { s: true, i: false });
  });

  test('re-running schema.sql twice keeps holidays and audit; the audit action list gains holiday_change once and keeps the others', async (t) => {
    const w = await world(t);
    await put(w, w.hr, THU);
    const snap = async () => ({ h: await w.db.sql(`select * from public.holidays order by id`), a: await w.db.sql(`select * from public.attendance_audit order by id`) });
    const before = await snap();
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    assert.deepEqual(await snap(), before);
    const defs = await w.db.sql(`select pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'public.attendance_audit'::regclass and contype = 'c' and conname = 'attendance_audit_action_check'`);
    assert.equal(defs.length, 1);
    for (const a of ['insert', 'link', 'zone_change', 'checkin_change', 'holiday_change']) assert.match(defs[0].d, new RegExp(`'${a}'`));
  });

  test('a database from before this slice (no table, shorter audit list) upgrades in place and keeps other slices\' actions', async (t) => {
    const w = await world(t);
    await w.db.exec(`drop table public.holidays cascade;
                     alter table public.attendance_audit drop constraint attendance_audit_action_check;
                     alter table public.attendance_audit add constraint attendance_audit_action_check check (action in ('insert','update','delete','role_change','team_change','profile_change','active_change','code_change','link','zone_change','checkin_change','some_future_action'));`);
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    assert.equal((await put(w, w.hr, THU)).name, 'Pongal');
    assert.equal((await audit(w)).length, 1);
    const [d] = await w.db.sql(`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'attendance_audit_action_check'`);
    assert.match(d.d, /some_future_action/);
  });
});
