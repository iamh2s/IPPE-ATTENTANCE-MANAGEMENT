// Slice L (docs/specs/L-owner-and-departments.md, update #2): the owner flag, owner-managed HR accounts, and departments.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, denied, SKIP, SCHEMA_FILE } from './harness.js';

const owner = (w, who) => w.db.sql(`update public.profiles set is_owner = true where id = $1`, [who.id]);
const prof = async (w, who) => (await w.db.sql(`select role, is_owner, active, supervisor_id, department, phone, email from public.profiles where id = $1`, [who.id]))[0];
const audits = (w, action) => w.db.sql(`select changed_by, employee_id, old_value, new_value from public.attendance_audit where action = $1 order by id`, [action]);
const rowError = async (promise, code, row) => {
  await assert.rejects(promise, (e) => { assert.equal(e.message, code); assert.equal(e.detail, `row ${row}`); return true; });
};
const firstOwner = (w, email) => w.db.sql(`select private.make_first_owner($1) as r`, [email]);

describe('the first owner (SQL Editor only)', { skip: SKIP }, () => {
  test('refuses the placeholder, an unknown email, the API and a signed-in session; once set, refuses a second time', async (t) => {
    const w = await world(t);
    await w.db.sql('update public.profiles set is_owner = false');  // before step 2 of the release: no owner yet
    await assert.rejects(firstOwner(w, 'OWNER_GMAIL_HERE'));
    await assert.rejects(firstOwner(w, 'nobody@example.com'));
    await assert.rejects(firstOwner(w, 'olly.off@example.com'), 'an inactive profile is not enough');
    await denied(w.db.query(w.hr, `select private.make_first_owner($1)`, ['hana.hr@example.com']));
    await assert.rejects(w.db.pg.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: w.hr.sub, role: 'authenticated' })]);
      await tx.query(`select private.make_first_owner('hana.hr@example.com')`);
    }), 'refused when auth.uid() is set, even as the superuser');
    assert.deepEqual(await w.db.sql(`select count(*)::int as n from public.profiles where is_owner`), [{ n: 0 }]);

    const [r] = await firstOwner(w, '  Eve.One@Example.com ');
    assert.equal(r.r, 'Eve One');
    assert.deepEqual(await prof(w, w.e1), { role: 'hr', is_owner: true, active: true, supervisor_id: null, department: null, phone: null, email: 'eve.one@example.com' });
    for (const [action, oldV, newV] of [['role_change', 'employee', 'hr'], ['team_change', w.sup.id, null], ['owner_change', 'false', 'true']]) {
      assert.deepEqual(await audits(w, action), [{ changed_by: null, employee_id: w.e1.id, old_value: oldV, new_value: newV }], action);
    }
    await assert.rejects(firstOwner(w, 'hana.hr@example.com'), 'an active owner exists');
  });

  test('recovery: once the lost owner is deactivated in the SQL Editor, the same line sets a new owner', async (t) => {
    const w = await world(t);
    await owner(w, w.hr);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.hr.id]);
    await firstOwner(w, 'hari.hr@example.com');
    assert.equal((await prof(w, w.hr2)).is_owner, true);
  });

  test('an owner is always HR (table check)', async (t) => {
    const w = await world(t);
    await assert.rejects(owner(w, w.e1));
  });
});

describe('owner-managed HR accounts', { skip: SKIP }, () => {
  test('an HR who is not an owner cannot make or remove HR, or change another HR; HR keeps everyone else', async (t) => {
    const w = await world(t);
    await owner(w, w.hr);
    await rejectsWith(w.db.rpc(w.hr2, 'set_role', { p_profile: w.e1.id, p_role: 'hr' }), 'owner_only');
    await rejectsWith(w.db.rpc(w.hr2, 'set_role', { p_profile: w.hr.id, p_role: 'employee' }), 'owner_only');
    await rejectsWith(w.db.rpc(w.hr2, 'set_role', { p_profile: w.hr2.id, p_role: 'supervisor' }), 'owner_only');
    await rejectsWith(w.db.rpc(w.hr2, 'set_active', { p_profile: w.hr.id, p_active: false }), 'owner_only');
    await rejectsWith(w.db.rpc(w.hr2, 'upsert_employee', { p: { id: w.hr.id, phone: '9876543210' } }), 'owner_only');
    await rejectsWith(w.db.rpc(w.hr2, 'upsert_employee', { p: { id: w.hr.id, email: 'taken.over@example.com' } }), 'owner_only');
    await rejectsWith(w.db.rpc(w.hr2, 'set_owner', { p_profile: w.hr2.id, p_owner: true }), 'owner_only');
    await rejectsWith(w.db.rpc(w.e1, 'set_owner', { p_profile: w.e1.id, p_owner: true }), 'forbidden');
    assert.deepEqual(await prof(w, w.hr), { role: 'hr', is_owner: true, active: true, supervisor_id: null, department: null, phone: null, email: 'hana.hr@example.com' });

    await w.db.rpc(w.hr2, 'set_role', { p_profile: w.e1.id, p_role: 'supervisor' });
    await w.db.rpc(w.hr2, 'set_active', { p_profile: w.e2.id, p_active: false });
    assert.equal((await w.db.rpc(w.hr2, 'upsert_employee', { p: { id: w.e4.id, phone: '9000000001' } })).phone, '9000000001');
    assert.equal((await w.db.rpc(w.hr2, 'upsert_employee', { p: { id: w.hr2.id, phone: '9000000002' } })).phone, '9000000002', 'own fields');
    assert.equal((await w.db.rpc(w.hr2, 'upsert_employee', { p: { id: w.hr.id, phone: null } })).phone, null, 'no change passes');

    await w.db.rpc(w.hr, 'set_role', { p_profile: w.e4.id, p_role: 'hr' });
    await w.db.rpc(w.hr, 'set_active', { p_profile: w.e4.id, p_active: false });
    await rejectsWith(w.db.rpc(w.hr2, 'set_active', { p_profile: w.e4.id, p_active: true }), 'owner_only');  // reactivating an HR too
    await w.db.rpc(w.hr, 'set_active', { p_profile: w.e4.id, p_active: true });
    await w.db.rpc(w.hr, 'set_active', { p_profile: w.hr2.id, p_active: false });
    assert.equal((await w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.e4.id, phone: '9000000003' } })).phone, '9000000003');
  });

  test('on their own row an HR who is not an owner changes only full_name and phone; anything else is owner_only and changes nothing', async (t) => {
    const w = await world(t);
    const row = () => w.db.sql(`select * from public.profiles where id = $1`, [w.hr2.id]);
    const before = await row();
    for (const p of [{ email: 'other.account@example.com' }, { wfh_eligible: true }, { worker_type: 'labour' }, { doj: '2020-01-01' },
      { date_of_leaving: '2026-12-31' }, { emp_code: 'X9' }, { department: 'IT' }]) {
      await rejectsWith(w.db.rpc(w.hr2, 'upsert_employee', { p: { id: w.hr2.id, ...p } }), 'owner_only');
    }
    assert.deepEqual(await row(), before);
    const r = await w.db.rpc(w.hr2, 'upsert_employee', { p: { id: w.hr2.id, full_name: 'Hari H', phone: '9000000004' } });
    assert.deepEqual([r.full_name, r.phone], ['Hari H', '9000000004']);
    assert.equal((await w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.hr.id, wfh_eligible: true } })).wfh_eligible, true, 'an owner edits their own row');
  });

  test('set_owner: an owner adds and removes owners (active HR only); the last active owner stays; audited, no-ops are not', async (t) => {
    const w = await world(t);
    await owner(w, w.hr);
    await rejectsWith(w.db.rpc(w.hr, 'set_owner', { p_profile: w.e1.id, p_owner: true }), 'invalid_input');
    await rejectsWith(w.db.rpc(w.hr, 'set_role', { p_profile: w.unlinked.id, p_role: 'hr' }), 'not_linked');
    await w.db.sql(`update public.profiles set role = 'hr' where id = $1`, [w.unlinked.id]);
    await rejectsWith(w.db.rpc(w.hr, 'set_owner', { p_profile: w.unlinked.id, p_owner: true }), 'not_linked');
    await rejectsWith(w.db.rpc(w.hr, 'set_owner', { p_profile: w.hr2.id, p_owner: null }), 'invalid_input');
    await rejectsWith(w.db.rpc(w.hr, 'set_owner', { p_profile: '00000000-0000-0000-0000-000000000000', p_owner: true }), 'invalid_input');
    await rejectsWith(w.db.rpc(w.hr, 'set_owner', { p_profile: w.hr.id, p_owner: false }), 'last_owner');
    await rejectsWith(w.db.rpc(w.hr, 'set_active', { p_profile: w.hr.id, p_active: false }), 'last_owner');
    await rejectsWith(w.db.rpc(w.hr, 'set_role', { p_profile: w.hr.id, p_role: 'employee' }), 'last_owner');
    await w.db.rpc(w.hr, 'set_owner', { p_profile: w.hr.id, p_owner: true });
    assert.deepEqual(await audits(w, 'owner_change'), [], 'no change, no audit');

    await w.db.rpc(w.hr, 'set_owner', { p_profile: w.hr2.id, p_owner: true });
    await w.db.rpc(w.hr2, 'set_role', { p_profile: w.hr.id, p_role: 'employee' });
    assert.deepEqual([(await prof(w, w.hr)).role, (await prof(w, w.hr)).is_owner], ['employee', false], 'taking HR away clears the owner flag');
    assert.deepEqual((await audits(w, 'role_change')).filter((a) => a.employee_id === w.hr.id),
      [{ changed_by: w.hr2.id, employee_id: w.hr.id, old_value: 'hr', new_value: 'employee' }]);
    await rejectsWith(w.db.rpc(w.hr2, 'set_owner', { p_profile: w.hr2.id, p_owner: false }), 'last_owner');
    assert.deepEqual(await audits(w, 'owner_change'), [
      { changed_by: w.hr.id, employee_id: w.hr2.id, old_value: 'false', new_value: 'true' },
      { changed_by: w.hr2.id, employee_id: w.hr.id, old_value: 'true', new_value: 'false' },
    ]);
  });

  test('two owners removing each other one after the other: the second is refused', async (t) => {
    const w = await world(t);
    await owner(w, w.hr);
    await owner(w, w.hr2);
    await w.db.rpc(w.hr, 'set_active', { p_profile: w.hr2.id, p_active: false });
    await rejectsWith(w.db.rpc(w.hr2, 'set_active', { p_profile: w.hr.id, p_active: false }), 'inactive');
    await rejectsWith(w.db.rpc(w.hr, 'set_owner', { p_profile: w.hr.id, p_owner: false }), 'last_owner');
  });

  test('import: an unchanged HR or owner row passes; a real change to one is owner_only with its row', async (t) => {
    const w = await world(t);
    await owner(w, w.hr);
    const imp = (who, rows) => w.db.rpc(who, 'import_employees', { p: rows });
    assert.deepEqual(await imp(w.hr2, [{ row: 2, emp_code: 'HR1', full_name: 'Hana HR' }, { row: 3, emp_code: 'E1', full_name: 'Eve One' }]),
      { created: 0, updated: 0, unchanged: 2 });
    await rowError(imp(w.hr2, [{ row: 2, emp_code: 'E1', phone: '9111111111' }, { row: 3, emp_code: 'HR1', full_name: 'Hana Changed' }]), 'owner_only', 3);
    assert.equal((await prof(w, w.e1)).phone, null, 'one transaction: nothing written');
    assert.equal((await imp(w.hr, [{ row: 2, emp_code: 'HR2', phone: '9222222222' }])).updated, 1, 'an owner may');
  });
});

describe('departments', { skip: SKIP }, () => {
  const save = (w, who, p) => w.db.rpc(who, 'save_department', { p });
  const names = async (w, who = w.e1) => (await w.db.rpc(who, 'get_departments')).map((d) => [d.name, d.active]);

  test('everyone reads the list (IT, Logistics, Others to start); the table itself is not readable', async (t) => {
    const w = await world(t);
    assert.deepEqual(await names(w), [['IT', true], ['Logistics', true], ['Others', true]]);
    await denied(w.db.query(w.hr, 'select * from public.departments'));
    await denied(w.db.query(w.hr, `insert into public.departments (name) values ('X')`));
  });

  test('HR adds, renames and turns off; names are plain text, 1 to 100, unique in any case; audited, no-ops are not', async (t) => {
    const w = await world(t);
    await rejectsWith(save(w, w.e1, { name: 'Yard' }), 'forbidden');
    await rejectsWith(save(w, w.sup, { name: 'Yard' }), 'forbidden');
    const y = await save(w, w.hr2, { name: ' Yard ' });
    assert.deepEqual([y.name, y.active], ['Yard', true]);
    for (const name of ['yard', 'it', ' IT ']) await rejectsWith(save(w, w.hr2, { name }), 'duplicate');
    for (const p of [{ name: '' }, { name: '   ' }, { name: 'x'.repeat(101) }, { name: '=SUM(1)' }, { name: '-1' }, { name: 'two\nlines' },
      { name: null }, {}, { id: 999999, name: 'X' }, { id: y.id, active: 'no' }, { id: y.id }]) {
      await rejectsWith(save(w, w.hr2, p), 'invalid_input');
    }
    await rejectsWith(w.db.rpc(w.hr2, 'save_department', { p: '"Yard"' }), 'invalid_input');
    assert.equal((await save(w, w.hr2, { id: y.id, name: 'Yard' })).name, 'Yard');
    const off = await save(w, w.hr2, { id: y.id, name: 'Stores', active: false });
    assert.deepEqual([off.name, off.active], ['Stores', false]);
    assert.deepEqual(await names(w), [['IT', true], ['Logistics', true], ['Others', true], ['Stores', false]]);
    const log = await audits(w, 'department_change');
    assert.deepEqual(log.map((a) => [a.changed_by, a.employee_id, a.old_value && JSON.parse(a.old_value), JSON.parse(a.new_value)]), [
      [w.hr2.id, null, null, { name: 'Yard', active: true }],
      [w.hr2.id, null, { name: 'Yard', active: true }, { name: 'Stores', active: false }],
    ]);
  });

  test('a profile names a department on the list, in its spelling; renames carry through; a turned-off one stays but cannot be picked', async (t) => {
    const w = await world(t);
    const up = (who, p) => w.db.rpc(w.hr, 'upsert_employee', { p: { id: who.id, ...p } });
    assert.equal((await up(w.e1, { department: ' logistics ' })).department, 'Logistics');
    await rejectsWith(up(w.e2, { department: 'Nowhere' }), 'unknown_department');
    const y = await save(w, w.hr, { name: 'Yard' });
    await up(w.e2, { department: 'Yard' });
    const people = (await audits(w, 'profile_change')).length;
    await save(w, w.hr, { id: y.id, name: 'Stores' });
    assert.equal((await prof(w, w.e2)).department, 'Stores', 'the rename carried through');
    assert.equal((await audits(w, 'profile_change')).length, people, 'a rename writes one department_change row, no profile_change rows');
    await save(w, w.hr, { id: y.id, active: false });
    assert.equal((await up(w.e2, { department: 'Stores', phone: '9333333333' })).phone, '9333333333', 'unchanged department passes');
    await rejectsWith(up(w.e1, { department: 'Stores' }), 'unknown_department');
    assert.equal((await up(w.e1, { department: '' })).department, null, 'blank clears');
    await assert.rejects(w.db.sql(`update public.profiles set department = 'Nowhere' where id = $1`, [w.e1.id]), 'the foreign key holds');
  });

  test('import: a department is matched in any case; an unknown one is a row error', async (t) => {
    const w = await world(t);
    const imp = (rows) => w.db.rpc(w.hr, 'import_employees', { p: rows });
    await imp([{ row: 2, emp_code: 'E1', department: 'it' }]);
    assert.equal((await prof(w, w.e1)).department, 'IT');
    await rowError(imp([{ row: 2, emp_code: 'E2', department: 'Others' }, { row: 3, emp_code: 'E4', department: 'Sales' }]), 'unknown_department', 3);
  });

  test('migration: existing text moves into the list without loss, tidied to one spelling, audited; a re-run changes nothing', async (t) => {
    const w = await world(t);
    await w.db.sql(`alter table public.profiles drop constraint profiles_department_fk`);
    const messy = [[w.e1, 'it'], [w.e2, ' IT '], [w.e4, 'ops'], [w.free, 'Ops'], [w.wfh, '  ']];
    for (const [who, d] of messy) await w.db.sql(`update public.profiles set department = $2 where id = $1`, [who.id, d]);
    const schema = readFileSync(SCHEMA_FILE, 'utf8');
    await w.db.exec(schema);
    assert.deepEqual(await names(w), [['IT', true], ['Logistics', true], ['Ops', true], ['Others', true]]);
    const got = [];
    for (const [who] of messy) got.push((await prof(w, who)).department);
    assert.deepEqual(got, ['IT', 'IT', 'Ops', 'Ops', null]);
    const log = await audits(w, 'profile_change');
    assert.deepEqual(log.map((a) => [a.changed_by, a.employee_id]).sort(), [w.e1, w.e2, w.e4, w.wfh].map((p) => [null, p.id]).sort());
    await w.db.exec(schema);
    assert.equal((await audits(w, 'profile_change')).length, 4, 'nothing new on a re-run');
  });
});
