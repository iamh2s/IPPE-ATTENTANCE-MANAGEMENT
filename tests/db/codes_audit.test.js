// upsert_status_code, the audit trail and get_audit (docs/CONTRACT.md sections 4, 6, 7).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, row, addDays } from './harness.js';

const CODE_KEYS = ['active', 'code', 'is_comp_off', 'label', 'present_value', 'sort'];
const AUDIT_KEYS = ['action', 'att_date', 'changed_at', 'changed_by', 'employee_id', 'id', 'new_value', 'old_value'];
const upsertCode = (w, who, p) => w.db.rpc(who, 'upsert_status_code', { p });
const audit = async (w, who, args = {}) => {
  const today = await w.db.today();
  return w.db.rpc(who, 'get_audit', { p_from: addDays(today, -1), p_to: today, ...args });
};

describe('upsert_status_code', { skip: SKIP }, () => {
  test('creates a code with defaults and the contract JSON shape', async (t) => {
    const w = await world(t);
    const c = await upsertCode(w, w.hr, { code: 'WO', label: 'Weekly off' });
    assert.deepEqual(Object.keys(c).sort(), CODE_KEYS);
    assert.deepEqual({ ...c, present_value: Number(c.present_value) }, { code: 'WO', label: 'Weekly off', present_value: 0, is_comp_off: false, active: true, sort: 100 });
  });

  test('stores every field', async (t) => {
    const w = await world(t);
    const c = await upsertCode(w, w.hr, { code: 'HDW', label: 'Half day work', present_value: 0.5, is_comp_off: true, active: true, sort: 55 });
    assert.deepEqual({ ...c, present_value: Number(c.present_value) }, { code: 'HDW', label: 'Half day work', present_value: 0.5, is_comp_off: true, active: true, sort: 55 });
  });

  test('a new code can be used in save_day at once and every user can read it', async (t) => {
    const w = await world(t);
    await upsertCode(w, w.hr, { code: 'WO', label: 'Weekly off' });
    assert.equal((await w.db.rpc(w.hr, 'save_day', { p_date: await w.db.workday(), p_rows: [row(w.e1, 'WO')] })).saved, 1);
    assert.ok((await w.db.query(w.e1, `select code from public.status_codes`)).some((r) => r.code === 'WO'));
  });

  test('updates an existing code (label, value, flags), leaving the key as is', async (t) => {
    const w = await world(t);
    const c = await upsertCode(w, w.hr, { code: 'PERM', label: 'Short permission', present_value: 0.5 });
    assert.deepEqual({ code: c.code, label: c.label, v: Number(c.present_value) }, { code: 'PERM', label: 'Short permission', v: 0.5 });
    assert.equal((await w.db.sql(`select count(*)::int as n from public.status_codes where code = 'PERM'`))[0].n, 1);
  });

  test('a deactivated code stops being accepted by save_day, old rows keep their status', async (t) => {
    const w = await world(t);
    const day = await w.db.workday();
    await w.db.rpc(w.hr, 'save_day', { p_date: day, p_rows: [row(w.e1, 'SL')] });
    await upsertCode(w, w.hr, { code: 'SL', active: false });
    await rejectsWith(w.db.rpc(w.hr, 'save_day', { p_date: addDays(day, -1), p_rows: [row(w.e1, 'SL')] }), 'unknown_code');
    assert.equal((await w.db.attendanceOf(w.e1))[0].status, 'SL');
    await upsertCode(w, w.hr, { code: 'SL', active: true });
    assert.equal((await w.db.rpc(w.hr, 'save_day', { p_date: addDays(day, -1), p_rows: [row(w.e1, 'SL')] })).saved, 1);
  });

  describe('validation (invalid_input)', () => {
    const bad = {
      'lower case code': { code: 'wo', label: 'x' },
      'code with a digit': { code: 'W1', label: 'x' },
      'code over 6 letters': { code: 'ABCDEFG', label: 'x' },
      'empty code': { code: '', label: 'x' },
      'missing code': { label: 'x' },
      'code with a space': { code: 'W O', label: 'x' },
      'missing label on create': { code: 'WO' },
      'empty label': { code: 'WO', label: '' },
      'label over 50 characters': { code: 'WO', label: 'l'.repeat(51) },
      'present_value 0.7': { code: 'WO', label: 'x', present_value: 0.7 },
      'present_value 2': { code: 'WO', label: 'x', present_value: 2 },
      'present_value -1': { code: 'WO', label: 'x', present_value: -1 },
      'present_value text': { code: 'WO', label: 'x', present_value: 'abc' },
      'sort that is not a number': { code: 'WO', label: 'x', sort: 'first' },
      'is_comp_off that is not a boolean': { code: 'WO', label: 'x', is_comp_off: 'maybe' },
    };
    for (const [name, p] of Object.entries(bad)) {
      test(`refuses ${name}`, async (t) => {
        const w = await world(t);
        const before = (await w.db.sql(`select count(*)::int as n from public.status_codes`))[0].n;
        await rejectsWith(upsertCode(w, w.hr, p), 'invalid_input');
        assert.equal((await w.db.sql(`select count(*)::int as n from public.status_codes`))[0].n, before);
      });
    }

    test('a payload that is not an object is refused', async (t) => {
      const w = await world(t);
      await rejectsWith(upsertCode(w, w.hr, [{ code: 'WO', label: 'x' }]), 'invalid_input');
    });

    test('accepts present_value 0, 0.5 and 1, a 6 letter code and a 50 character label', async (t) => {
      const w = await world(t);
      for (const [code, v] of [['VZA', 0], ['VZB', 0.5], ['VZC', 1]]) await upsertCode(w, w.hr, { code, label: 'x', present_value: v });
      await upsertCode(w, w.hr, { code: 'ABCDEF', label: 'l'.repeat(50) });
    });
  });

  test('only HR may call it', async (t) => {
    const w = await world(t);
    await rejectsWith(upsertCode(w, w.sup, { code: 'ZZ', label: 'x' }), 'forbidden');
    await rejectsWith(upsertCode(w, w.e1, { code: 'ZZ', label: 'x' }), 'forbidden');
    await rejectsWith(upsertCode(w, w.e1, { code: 'P', label: 'Hacked', present_value: 0 }), 'forbidden');
    await denied(upsertCode(w, 'anon', { code: 'ZZ', label: 'x' }));
    assert.equal((await w.db.sql(`select present_value::int as v from public.status_codes where code = 'P'`))[0].v, 1);
  });
});

describe('audit trail', { skip: SKIP }, () => {
  test('save_day: insert, update and delete each leave one row with the right old and new value', async (t) => {
    const w = await world(t);
    const day = await w.db.workday();
    const save = (status) => w.db.rpc(w.hr, 'save_day', { p_date: day, p_rows: [row(w.e1, status)] });
    await save('P');
    await save('A');
    await save(null);
    const rows = await w.db.auditFor(w.e1);
    assert.deepEqual(rows.map((r) => [r.action, r.old_value, r.new_value]), [['insert', null, 'P'], ['update', 'P', 'A'], ['delete', 'A', null]]);
    for (const r of rows) assert.deepEqual({ by: r.changed_by, emp: r.employee_id, date: r.att_date }, { by: w.hr.id, emp: w.e1.id, date: day });
  });

  test('a note is recorded with the value', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.hr, 'save_day', { p_date: await w.db.workday(), p_rows: [row(w.e1, 'P', 'came late')] });
    const [r] = await w.db.auditFor(w.e1, 'insert');
    assert.ok(r.new_value.startsWith('P'));
    assert.ok(r.new_value.includes('came late'));
  });

  test('a supervisor’s change is attributed to the supervisor', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.sup, 'save_day', { p_date: await w.db.workday(), p_rows: [row(w.e1, 'P')] });
    assert.equal((await w.db.auditFor(w.e1, 'insert'))[0].changed_by, w.sup.id);
  });

  test('a change made in the SQL editor is audited with changed_by null', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-01', 'P');
    await w.db.sql(`update public.attendance set status = 'A' where employee_id = $1`, [w.e1.id]);
    await w.db.sql(`delete from public.attendance where employee_id = $1`, [w.e1.id]);
    const rows = await w.db.auditFor(w.e1);
    assert.deepEqual(rows.map((r) => r.action), ['insert', 'update', 'delete']);
    assert.ok(rows.every((r) => r.changed_by === null));
  });

  test('every other change type leaves its audit row: profile, active, role, team, code, link', async (t) => {
    const w = await world(t);
    const p = await w.db.rpc(w.hr, 'upsert_employee', { p: { email: 'aud@example.com', full_name: 'Aud', emp_code: 'AUD' } });
    const target = { id: p.id };
    await w.db.rpc(w.hr, 'upsert_employee', { p: { id: p.id, full_name: 'Aud Two' } });
    await w.db.rpc(w.hr, 'set_active', { p_profile: p.id, p_active: false });
    await w.db.rpc(w.hr, 'set_active', { p_profile: p.id, p_active: true });
    await w.db.rpc(w.hr, 'set_role', { p_profile: p.id, p_role: 'supervisor' });
    await w.db.rpc(w.hr, 'set_supervisor', { p_employee: p.id, p_supervisor: w.sup.id });
    await w.db.rpc(await w.db.addUser({ email: 'aud@example.com' }), 'link_profile');
    const count = async (action) => (await w.db.auditFor(target, action)).length;
    assert.equal(await count('profile_change'), 2);
    assert.equal(await count('active_change'), 2);
    assert.equal(await count('role_change'), 1);
    assert.equal(await count('team_change'), 1);
    assert.equal(await count('link'), 1);

    await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'AUD', label: 'Audit probe' } });
    const [codeRow] = await w.db.sql(`select action, changed_by from public.attendance_audit where action = 'code_change' order by id desc limit 1`);
    assert.deepEqual(codeRow, { action: 'code_change', changed_by: w.hr.id });
  });

  test('a failed call leaves no audit row behind', async (t) => {
    const w = await world(t);
    const count = async () => (await w.db.sql(`select count(*)::int as n from public.attendance_audit`))[0].n;
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.hr2.id]);
    await w.db.sql(`update public.profiles set is_owner = true where id = $1`, [w.hr.id]); // slice L: only an owner changes an HR
    const before = await count();
    await rejectsWith(w.db.rpc(w.hr, 'set_role', { p_profile: w.e1.id, p_role: 'nonsense' }), 'invalid_input');
    await rejectsWith(w.db.rpc(w.hr, 'set_active', { p_profile: w.hr.id, p_active: false }), 'last_hr');
    await rejectsWith(w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.e1.id, full_name: '' } }), 'invalid_input');
    assert.equal(await count(), before);
  });
});

describe('get_audit', { skip: SKIP }, () => {
  test('only HR may read it', async (t) => {
    const w = await world(t);
    for (const who of [w.sup, w.e1]) await rejectsWith(audit(w, who), 'forbidden');
    await rejectsWith(audit(w, w.stranger), 'not_registered');
    await rejectsWith(audit(w, w.off), 'inactive');
    await denied(audit(w, 'anon'));
  });

  test('rows have exactly the contract fields', async (t) => {
    const w = await world(t);
    await w.db.rpc(w.hr, 'save_day', { p_date: await w.db.workday(), p_rows: [row(w.e1, 'P')] });
    const [r] = await audit(w, w.hr);
    assert.deepEqual(Object.keys(r).sort(), AUDIT_KEYS);
    assert.deepEqual({ action: r.action, old: r.old_value, new: r.new_value, by: r.changed_by, emp: r.employee_id }, { action: 'insert', old: null, new: 'P', by: w.hr.id, emp: w.e1.id });
    assert.ok(!Number.isNaN(Date.parse(r.changed_at)));
  });

  test('newest first', async (t) => {
    const w = await world(t);
    const day = await w.db.workday();
    for (const s of ['P', 'A', 'OD', 'SL']) await w.db.rpc(w.hr, 'save_day', { p_date: day, p_rows: [row(w.e1, s)] });
    const rows = await audit(w, w.hr, { p_employee: w.e1.id });
    assert.deepEqual(rows.map((r) => r.new_value), ['SL', 'OD', 'A', 'P']);
    const ids = rows.map((r) => r.id);
    assert.deepEqual(ids, [...ids].sort((a, b) => b - a));
  });

  test('filters by employee', async (t) => {
    const w = await world(t);
    const day = await w.db.workday();
    await w.db.rpc(w.hr, 'save_day', { p_date: day, p_rows: [row(w.e1, 'P'), row(w.e2, 'A')] });
    const only1 = await audit(w, w.hr, { p_employee: w.e1.id });
    assert.deepEqual(only1.map((r) => r.employee_id), [w.e1.id]);
    const all = await audit(w, w.hr);
    assert.ok(all.length >= 2);
  });

  test('range is by day of the change, inclusive: today is inside [today, today], an older window is empty', async (t) => {
    const w = await world(t);
    const today = await w.db.today();
    await w.db.rpc(w.hr, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P')] });
    assert.equal((await audit(w, w.hr, { p_from: today, p_to: today, p_employee: w.e1.id })).length, 1);
    assert.deepEqual(await audit(w, w.hr, { p_from: addDays(today, -10), p_to: addDays(today, -1), p_employee: w.e1.id }), []);
    assert.deepEqual(await audit(w, w.hr, { p_from: addDays(today, 1), p_to: addDays(today, 5), p_employee: w.e1.id }), []);
  });

  test('the day of a change is its Asia/Kolkata date, whatever the session time zone', async (t) => {
    const w = await world(t);
    // 18:29:59 UTC is 23:59:59 IST on the 14th; one second later it is the 15th in India.
    const at = async (ts) => (await w.db.sql(`insert into public.attendance_audit (changed_at, action, employee_id, new_value) values ($1, 'update', $2, $3) returning id`, [ts, w.e1.id, ts]))[0].id;
    const late14 = await at('2026-12-14T18:29:59Z');
    const early15 = await at('2026-12-14T18:30:00Z');
    const ids = async (from, to, tz) => (await w.db.as(w.hr, async (tx) => {
      if (tz) await tx.sql(`set local time zone '${tz}'`);
      return (await tx.sql(`select public.get_audit($1::date, $2::date, $3::uuid) as r`, [from, to, w.e1.id]))[0].r;
    })).map((r) => r.id);
    for (const tz of [null, 'UTC', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      assert.deepEqual(await ids('2026-12-14', '2026-12-14', tz), [late14], `14th, tz ${tz}`);
      assert.deepEqual(await ids('2026-12-15', '2026-12-15', tz), [early15], `15th, tz ${tz}`);
      assert.deepEqual((await ids('2026-12-14', '2026-12-15', tz)).sort((a, b) => a - b), [late14, early15], `both, tz ${tz}`);
    }
  });

  test('pages with p_limit and p_offset without gaps or repeats', async (t) => {
    const w = await world(t);
    const day = await w.db.workday();
    for (const s of ['P', 'A', 'OD', 'SL', 'CL']) await w.db.rpc(w.hr, 'save_day', { p_date: day, p_rows: [row(w.e1, s)] });
    const full = await audit(w, w.hr, { p_employee: w.e1.id });
    const p1 = await audit(w, w.hr, { p_employee: w.e1.id, p_limit: 2, p_offset: 0 });
    const p2 = await audit(w, w.hr, { p_employee: w.e1.id, p_limit: 2, p_offset: 2 });
    const p3 = await audit(w, w.hr, { p_employee: w.e1.id, p_limit: 2, p_offset: 4 });
    assert.deepEqual([...p1, ...p2, ...p3].map((r) => r.id), full.map((r) => r.id));
    assert.deepEqual([p1.length, p2.length, p3.length], [2, 2, 1]);
    assert.deepEqual(await audit(w, w.hr, { p_employee: w.e1.id, p_limit: 2, p_offset: 50 }), []);
  });

  test('the default page is 200 rows and p_limit 1000 is the largest allowed', async (t) => {
    const w = await world(t);
    await w.db.sql(`insert into public.attendance_audit (action, employee_id) select 'update', $1 from generate_series(1, 1100)`, [w.e1.id]);
    assert.equal((await audit(w, w.hr)).length, 200);
    assert.equal((await audit(w, w.hr, { p_limit: 1000 })).length, 1000);
    assert.equal((await audit(w, w.hr, { p_limit: 1 })).length, 1);
  });

  test('p_limit outside 1..1000 and a negative offset are invalid_input', async (t) => {
    const w = await world(t);
    for (const p_limit of [0, -5, 1001, null]) await rejectsWith(audit(w, w.hr, { p_limit }), 'invalid_input');
    await rejectsWith(audit(w, w.hr, { p_offset: -1 }), 'invalid_input');
  });

  test('range must be forward and at most 366 days', async (t) => {
    const w = await world(t);
    const today = await w.db.today();
    await rejectsWith(audit(w, w.hr, { p_from: today, p_to: addDays(today, -1) }), 'range_too_large');
    await rejectsWith(audit(w, w.hr, { p_from: addDays(today, -367), p_to: today }), 'range_too_large');
    assert.ok(Array.isArray(await audit(w, w.hr, { p_from: addDays(today, -366), p_to: today })));
  });
});
