// Slice H, import_employees, and slice N, export_all (docs/orders/2026-12-17.md, docs/specs/H-import.md).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, addDepartments } from './harness.js';

const imp = (w, who, rows) => w.db.rpc(who, 'import_employees', { p: rows });
const person = (n, extra = {}) => ({ row: n + 1, emp_code: `N${n}`, full_name: `New Person ${n}`, email: `new${n}@example.com`, ...extra });
const count = async (w, sql, args = []) => (await w.db.sql(`select count(*)::int as n from ${sql}`, args))[0].n;
/** The row number in the error's detail ("row 7"), so the preview can point at the line. */
const failsAt = (promise, code, row) => assert.rejects(promise, (e) => {
  assert.equal(e.message, code);
  assert.equal(e.detail, `row ${row}`);
  return true;
});

describe('import_employees (slice H)', { skip: SKIP }, () => {
  test('creates new people and updates existing ones matched by emp_code; blank cells keep the value; unchanged rows write nothing', async (t) => {
    const w = await world(t);
    await addDepartments(w.db, "Site A", "Plant");  // slice L: a department comes from the list
    await w.db.sql(`update public.profiles set phone = '98765 00001', doj = '2023-04-01' where id = $1`, [w.e1.id]);
    const r = await imp(w, w.hr, [
      person(1, { department: '  Site A ', phone: '+91 98765 43210', doj: '2024-08-01', wfh_eligible: true }),
      person(2),
      { row: 4, emp_code: 'E1', full_name: 'Eve One-Renamed', email: 'eve.one@example.com', department: 'Plant', phone: '', doj: null },
      { row: 5, emp_code: 'E2', full_name: 'Eli Two', email: 'eli.two@example.com' },
    ]);
    assert.deepEqual(r, { created: 2, updated: 1, unchanged: 1 });
    const [n1] = await w.db.sql(`select full_name, department, phone, doj::text, wfh_eligible, role, active from public.profiles where emp_code = 'N1'`);
    assert.deepEqual(n1, { full_name: 'New Person 1', department: 'Site A', phone: '+91 98765 43210', doj: '2024-08-01', wfh_eligible: true, role: 'employee', active: true });
    const [e1] = await w.db.sql(`select full_name, department, phone, doj::text, role, supervisor_id from public.profiles where id = $1`, [w.e1.id]);
    assert.deepEqual(e1, { full_name: 'Eve One-Renamed', department: 'Plant', phone: '98765 00001', doj: '2023-04-01', role: 'employee', supervisor_id: w.sup.id },
      'the blank phone and doj cells kept their values');
    assert.equal(await count(w, `public.attendance_audit where action = 'profile_change' and changed_by = $1`, [w.hr.id]), 3, 'two created, one changed');
  });

  test('worker type: Staff or Labour in any case; a blank cell keeps it and new people are staff; anything else is that row\'s problem; audited', async (t) => {
    const w = await world(t);
    const r = await imp(w, w.hr, [person(1, { worker_type: 'LABOUR' }), person(2, { worker_type: '' }),
      { row: 4, emp_code: 'E1', full_name: 'Eve One', email: 'eve.one@example.com', worker_type: null },
      { row: 5, emp_code: 'E2', full_name: 'Eli Two', email: 'eli.two@example.com', worker_type: ' Labour ' },
      { row: 6, emp_code: 'E4', full_name: 'Eva Four', email: 'eva.four@example.com', worker_type: 'Staff' }]);
    assert.deepEqual(r, { created: 2, updated: 1, unchanged: 2 });
    const types = await w.db.sql(`select emp_code, worker_type from public.profiles where emp_code in ('N1', 'N2', 'E1', 'E2', 'E4') order by 1`);
    assert.deepEqual(types.map((x) => [x.emp_code, x.worker_type]), [['E1', 'staff'], ['E2', 'labour'], ['E4', 'staff'], ['N1', 'labour'], ['N2', 'staff']]);
    const [audit] = await w.db.sql(`select old_value, new_value from public.attendance_audit where action = 'profile_change' and employee_id = $1`, [w.e2.id]);
    assert.match(audit.new_value, /"worker_type": ?"labour"/);
    await failsAt(imp(w, w.hr, [person(7), person(8, { worker_type: 'Contract' })]), 'invalid_input', 9);
    assert.equal(await count(w, `public.profiles where emp_code = 'N7'`), 0, 'one bad row saves nothing');
  });

  test('a role, supervisor_id or active key changes nothing; an inactive person is updated and stays inactive', async (t) => {
    const w = await world(t);
    await addDepartments(w.db, "Store");  // slice L: a department comes from the list
    await imp(w, w.hr, [{ row: 2, emp_code: 'E6', full_name: 'Olly Off', email: 'olly.off@example.com', department: 'Store', role: 'hr', supervisor_id: null, active: true },
      person(3, { role: 'hr' })]);
    const [off] = await w.db.sql(`select department, role, active, supervisor_id from public.profiles where id = $1`, [w.off.id]);
    assert.deepEqual(off, { department: 'Store', role: 'employee', active: false, supervisor_id: w.sup.id });
    assert.equal((await w.db.sql(`select role from public.profiles where emp_code = 'N3'`))[0].role, 'employee');
  });

  test('one bad row saves nothing and names its row: plain text, lengths, formulas, phone, doj, email', async (t) => {
    const w = await world(t);
    const bad = [
      { full_name: 'Tab\there' }, { full_name: 'RTL ‮' }, { department: 'zero​width' }, { emp_code: 'N⁦' }, { full_name: '' },
      { full_name: 'x'.repeat(101) }, { emp_code: 'x'.repeat(21) }, { full_name: '=HYPERLINK("x")' }, { department: '+cmd' }, { department: '@SUM(1)' },
      { phone: '12' }, { phone: 'call me' }, { doj: '2024-02-30' }, { doj: 'today' }, { doj: '1949-12-31' }, { email: 'not-an-email' }, { email: null },
    ];
    for (const b of bad) await failsAt(imp(w, w.hr, [person(1), person(2, b)]), 'invalid_input', 3);
    assert.equal(await count(w, `public.profiles where emp_code like 'N%'`), 0);
    await addDepartments(w.db, 'हिंदी');
    assert.equal((await imp(w, w.hr, [person(1, { full_name: 'தமிழ் பெயர்', department: 'हिंदी' })])).created, 1, 'Tamil and Hindi are plain text');
  });

  test('duplicates: a code or email twice in the file, or an email already used under another code; an email change is refused', async (t) => {
    const w = await world(t);
    await failsAt(imp(w, w.hr, [person(1), person(2, { emp_code: 'N1' })]), 'duplicate', 3);
    await failsAt(imp(w, w.hr, [person(1), person(2, { email: 'NEW1@example.com' })]), 'duplicate', 3);
    await failsAt(imp(w, w.hr, [person(1, { email: 'eve.one@example.com' })]), 'duplicate', 2);
    await failsAt(imp(w, w.hr, [{ row: 9, emp_code: 'E1', full_name: 'Eve One', email: 'eve.new@example.com' }]), 'invalid_input', 9);
    assert.equal(await count(w, `public.profiles where emp_code like 'N%'`), 0);
  });

  test('HR only; 1 to 500 rows (too_many_rows); not an array is invalid_input; one call is one write', async (t) => {
    const w = await world(t);
    for (const who of [w.sup, w.e1]) await rejectsWith(imp(w, who, [person(1)]), 'forbidden');
    for (const p of [[], {}, null, [1]]) await rejectsWith(imp(w, w.hr, p), 'invalid_input');
    await rejectsWith(imp(w, w.hr, Array.from({ length: 501 }, (_, i) => person(i))), 'too_many_rows');
    assert.equal((await imp(w, w.hr, Array.from({ length: 500 }, (_, i) => person(i)))).created, 500);
    assert.equal(await count(w, `private.rate_log where user_id = $1 and rpc = 'write'`, [w.hr.sub]), 1);
  });
});

describe('upsert_employee shares the import checks', { skip: SKIP }, () => {
  test('the People form refuses names and departments that are not plain text', async (t) => {
    const w = await world(t);
    for (const p of [{ full_name: 'Eve\nOne' }, { department: 'Site‮A' }, { emp_code: 'E1​' }]) {
      await rejectsWith(w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.e1.id, ...p } }), 'invalid_input');
    }
  });
});

describe('export_all (slice N)', { skip: SKIP }, () => {
  test('HR gets every public table, profiles without user_id; audited as export_all; read budget', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-14', 'P');
    const r = await w.db.rpc(w.hr, 'export_all');
    const tables = (await w.db.sql(`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition order by 1`)).map((x) => x.t);
    assert.deepEqual(Object.keys(r).sort(), tables, 'a new table must be added to export_all');
    assert.equal(r.profiles.length, await count(w, 'public.profiles'));
    assert.ok(r.profiles.every((p) => !('user_id' in p)));
    assert.deepEqual(r.attendance.map((a) => [a.employee_id, a.att_date, a.status]), [[w.e1.id, '2026-12-14', 'P']]);
    const [a] = await w.db.sql(`select changed_by, employee_id from public.attendance_audit where action = 'export_all'`);
    assert.deepEqual(a, { changed_by: w.hr.id, employee_id: null });
    assert.equal(await count(w, `private.rate_log where user_id = $1 and rpc = 'read'`, [w.hr.sub]), 1);
  });

  test('anyone else is forbidden and nothing is audited', async (t) => {
    const w = await world(t);
    for (const who of [w.sup, w.e1, w.stranger]) await assert.rejects(w.db.rpc(who, 'export_all'));
    await rejectsWith(w.db.rpc(w.sup, 'export_all'), 'forbidden');
    assert.equal(await count(w, `public.attendance_audit where action = 'export_all'`), 0);
  });
});
