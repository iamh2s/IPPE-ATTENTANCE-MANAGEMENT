// upsert_employee, set_active, set_role, set_supervisor, last-HR guard (docs/CONTRACT.md sections 3 and 6).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, row, addDepartments, addDays } from './harness.js';

const PROFILE_KEYS = ['active', 'date_of_leaving', 'department', 'doj', 'email', 'emp_code', 'full_name', 'id', 'is_owner', 'phone', 'role', 'supervisor_id', 'web_checkin', 'wfh_eligible', 'worker_type'];
const upsert = (w, who, p) => w.db.rpc(who, 'upsert_employee', { p });
const profile = async (db, id) => (await db.sql(`select * from public.profiles where id = $1`, [id]))[0];
const NEW = { email: 'new.person@example.com', full_name: 'New Person', emp_code: 'N1' };

describe('upsert_employee', { skip: SKIP }, () => {
  test('creates a profile with safe defaults, a normalised email, and the contract JSON shape', async (t) => {
    const w = await world(t);
    await addDepartments(w.db, "Site A");  // slice L: a department comes from the list
    const p = await upsert(w, w.hr, { ...NEW, email: '  New.Person@Example.COM ', department: 'Site A', wfh_eligible: true });
    assert.deepEqual(Object.keys(p).sort(), PROFILE_KEYS);
    assert.deepEqual({ ...p, id: undefined }, {
      id: undefined, email: 'new.person@example.com', full_name: 'New Person', emp_code: 'N1', department: 'Site A',
      role: 'employee', supervisor_id: null, wfh_eligible: true, active: true, doj: null, date_of_leaving: null, phone: null, worker_type: 'staff', is_owner: false,
      web_checkin: false,
    });
    const stored = await profile(w.db, p.id);
    assert.equal(stored.user_id, null, 'a new profile is not linked until the person signs in');
  });

  test('the new person can sign in with Google and is linked', async (t) => {
    const w = await world(t);
    const p = await upsert(w, w.hr, NEW);
    const g = await w.db.addUser({ email: 'new.person@example.com' });
    assert.equal((await w.db.rpc(g, 'link_profile')).id, p.id);
  });

  test('updates name, code, department and the WFH flag of an existing profile', async (t) => {
    const w = await world(t);
    await addDepartments(w.db, "Yard");  // slice L: a department comes from the list
    const p = await upsert(w, w.hr, { id: w.e1.id, email: 'eve.one@example.com', full_name: 'Eve Renamed', emp_code: 'E1X', department: 'Yard', wfh_eligible: true });
    assert.equal(p.id, w.e1.id);
    assert.deepEqual({ n: p.full_name, c: p.emp_code, d: p.department, w: p.wfh_eligible }, { n: 'Eve Renamed', c: 'E1X', d: 'Yard', w: true });
    assert.equal((await profile(w.db, w.e1.id)).full_name, 'Eve Renamed');
  });

  test('never touches role, supervisor, active or user_id, even when the payload tries to', async (t) => {
    const w = await world(t);
    const before = await profile(w.db, w.e1.id);
    await assert.doesNotReject(upsert(w, w.hr, {
      id: w.e1.id, full_name: 'Eve Sneaky', role: 'hr', supervisor_id: w.sup2.id, active: false, user_id: w.stranger.sub,
    }).catch((e) => { if (e.message !== 'invalid_input') throw e; }));
    const after = await profile(w.db, w.e1.id);
    for (const k of ['role', 'supervisor_id', 'active', 'user_id']) assert.equal(after[k], before[k], k);
  });

  test('a creation payload cannot set role or active either', async (t) => {
    const w = await world(t);
    const p = await upsert(w, w.hr, { ...NEW, role: 'hr', active: false, supervisor_id: w.sup.id }).catch(() => null);
    if (p) assert.deepEqual({ role: p.role, active: p.active, supervisor_id: p.supervisor_id }, { role: 'employee', active: true, supervisor_id: null });
  });

  describe('validation (invalid_input)', () => {
    const bad = {
      'email without @': { ...NEW, email: 'no-at-sign' },
      'email with two @': { ...NEW, email: 'a@@example.com' },
      'email with a space': { ...NEW, email: 'sp ace@example.com' },
      'empty email': { ...NEW, email: '' },
      'missing email': { full_name: 'X', emp_code: 'X1' },
      'empty name': { ...NEW, full_name: '' },
      'blank name': { ...NEW, full_name: '   ' },
      'name over 100 characters': { ...NEW, full_name: 'n'.repeat(101) },
      'empty employee code': { ...NEW, emp_code: '' },
      'employee code over 20 characters': { ...NEW, emp_code: 'c'.repeat(21) },
      'WFH flag that is not a boolean': { ...NEW, wfh_eligible: 'maybe' },
    };
    for (const [name, p] of Object.entries(bad)) {
      test(`refuses ${name}`, async (t) => {
        const w = await world(t);
        const before = (await w.db.sql(`select count(*)::int as n from public.profiles`))[0].n;
        await rejectsWith(upsert(w, w.hr, p), 'invalid_input');
        assert.equal((await w.db.sql(`select count(*)::int as n from public.profiles`))[0].n, before);
      });
    }

    test('refuses a payload that is not an object, an unknown id and a malformed id', async (t) => {
      const w = await world(t);
      await rejectsWith(upsert(w, w.hr, [NEW]), 'invalid_input');
      await rejectsWith(upsert(w, w.hr, { ...NEW, id: '00000000-0000-0000-0000-000000000000' }), 'invalid_input');
      await rejectsWith(upsert(w, w.hr, { ...NEW, id: 'nope' }), 'invalid_input');
    });

    test('accepts the limits: a 100 character name and a 20 character code', async (t) => {
      const w = await world(t);
      const p = await upsert(w, w.hr, { ...NEW, full_name: 'n'.repeat(100), emp_code: 'c'.repeat(20) });
      assert.equal(p.full_name.length, 100);
      assert.equal(p.emp_code.length, 20);
    });
  });

  describe('length caps', () => {
    const email = (n) => `${'a'.repeat(n - '@example.com'.length)}@example.com`;

    test('an email of 254 characters is accepted, 255 is invalid_input', async (t) => {
      const w = await world(t);
      const ok = await upsert(w, w.hr, { ...NEW, email: email(254) });
      assert.equal(ok.email.length, 254);
      await rejectsWith(upsert(w, w.hr, { ...NEW, email: email(255), emp_code: 'N2' }), 'invalid_input');
    });

    test('a department of 100 characters (on the list) is accepted; 101 can never be on the list, on create and on update', async (t) => {
      const w = await world(t);
      await addDepartments(w.db, 'd'.repeat(100));
      assert.equal((await upsert(w, w.hr, { ...NEW, department: 'd'.repeat(100) })).department.length, 100);
      await assert.rejects(addDepartments(w.db, 'd'.repeat(101)), 'the list holds 100 at most');
      await rejectsWith(upsert(w, w.hr, { ...NEW, email: 'two@example.com', emp_code: 'N2', department: 'd'.repeat(101) }), 'unknown_department');
      await rejectsWith(upsert(w, w.hr, { id: w.e1.id, department: 'd'.repeat(101) }), 'unknown_department');
      assert.equal((await profile(w.db, w.e1.id)).department, null);
    });

    test('an email change to an over-long address on a linked profile is refused and keeps the link', async (t) => {
      const w = await world(t);
      await rejectsWith(upsert(w, w.hr, { id: w.e1.id, email: email(255) }), 'invalid_input');
      assert.equal((await profile(w.db, w.e1.id)).user_id, w.e1.sub);
    });
  });

  describe('date of joining and phone', () => {
    const audit = (w, id) => w.db.sql(`select old_value, new_value from public.attendance_audit where employee_id = $1 and action = 'profile_change' order by id`, [id]);

    test('are stored trimmed, returned in the profile and audited with old and new values', async (t) => {
      const w = await world(t);
      const p = await upsert(w, w.hr, { id: w.e1.id, doj: ' 2024-08-01 ', phone: ' +91 98765 43210 ' });
      assert.deepEqual({ doj: p.doj, phone: p.phone }, { doj: '2024-08-01', phone: '+91 98765 43210' });
      const rows = await audit(w, w.e1.id);
      assert.equal(rows.length, 1);
      assert.equal(JSON.parse(rows[0].old_value).phone, null);
      assert.equal(JSON.parse(rows[0].new_value).phone, '+91 98765 43210');
      assert.equal(JSON.parse(rows[0].new_value).doj, '2024-08-01');
    });

    test('an empty string clears them; leaving them out keeps them', async (t) => {
      const w = await world(t);
      await upsert(w, w.hr, { id: w.e1.id, doj: '2024-08-01', phone: '9876543210' });
      const kept = await upsert(w, w.hr, { id: w.e1.id, full_name: 'Eve Kept' });
      assert.deepEqual({ doj: kept.doj, phone: kept.phone }, { doj: '2024-08-01', phone: '9876543210' });
      const cleared = await upsert(w, w.hr, { id: w.e1.id, doj: '', phone: '  ' });
      assert.deepEqual({ doj: cleared.doj, phone: cleared.phone }, { doj: null, phone: null });
    });

    test('can be set when creating a person', async (t) => {
      const w = await world(t);
      const p = await upsert(w, w.hr, { ...NEW, doj: '2025-01-15', phone: '(044) 2345-6789' });
      assert.deepEqual({ doj: p.doj, phone: p.phone }, { doj: '2025-01-15', phone: '(044) 2345-6789' });
    });

    const badDoj = ['infinity', '-infinity', 'epoch', 'today', 'tomorrow', '0001-01-01', '1949-12-31', '2999-12-31', '12/31/2024', '2024-02-30', '2024-13-01', '20240801', 'x'];
    for (const doj of badDoj) {
      test(`refuses date of joining ${JSON.stringify(doj)} and changes nothing`, async (t) => {
        const w = await world(t);
        await rejectsWith(upsert(w, w.hr, { id: w.e1.id, doj }), 'invalid_input');
        assert.equal((await profile(w.db, w.e1.id)).doj, null);
      });
    }

    test('a date of joining a year ahead is the limit: next year is fine, two years is not', async (t) => {
      const w = await world(t);
      const iso = (d) => d.toISOString().slice(0, 10);
      const soon = new Date(Date.now() + 200 * 864e5);
      const far = new Date(Date.now() + 800 * 864e5);
      assert.equal((await upsert(w, w.hr, { id: w.e1.id, doj: iso(soon) })).doj, iso(soon));
      await rejectsWith(upsert(w, w.hr, { id: w.e1.id, doj: iso(far) }), 'invalid_input');
    });

    const badPhone = {
      'only dashes': '-----', 'letters': 'call me', 'too few digits (4)': '12-34', 'too many digits (16)': '1234567890123456',
      'over 20 characters': '+91 98765 43210 12345 6', 'a formula': '=1+1', 'an @ sign': '98765@4321',
    };
    for (const [name, phone] of Object.entries(badPhone)) {
      test(`refuses a phone with ${name} and changes nothing`, async (t) => {
        const w = await world(t);
        await rejectsWith(upsert(w, w.hr, { id: w.e1.id, phone }), 'invalid_input');
        assert.equal((await profile(w.db, w.e1.id)).phone, null);
      });
    }

    test('accepts the phone limits: 5 digits and 15 digits', async (t) => {
      const w = await world(t);
      assert.equal((await upsert(w, w.hr, { id: w.e1.id, phone: '12345' })).phone, '12345');
      assert.equal((await upsert(w, w.hr, { id: w.e1.id, phone: '+123456789012345' })).phone, '+123456789012345');
    });

    test('a supervisor reads the phone of their team only; an employee reads only their own', async (t) => {
      const w = await world(t);
      await upsert(w, w.hr, { id: w.e1.id, phone: '9876543210', doj: '2024-08-01' });
      await upsert(w, w.hr, { id: w.e4.id, phone: '9123456780' });
      const sup = await w.db.query(w.sup, `select id, phone from public.profiles where phone is not null`);
      assert.deepEqual(sup.map((r) => r.id), [w.e1.id], 'sup sees e1 (own team), not e4 (another team)');
      const own = await w.db.query(w.e1, `select id, phone from public.profiles where phone is not null`);
      assert.deepEqual(own.map((r) => r.id), [w.e1.id]);
      const other = await w.db.query(w.e2, `select id, phone from public.profiles where phone is not null`);
      assert.deepEqual(other, [], 'a colleague sees nobody’s phone');
    });
  });

  describe('duplicate', () => {
    test('same email (any case) or same employee code is refused on create', async (t) => {
      const w = await world(t);
      await rejectsWith(upsert(w, w.hr, { ...NEW, email: 'EVE.ONE@example.com' }), 'duplicate');
      await rejectsWith(upsert(w, w.hr, { ...NEW, emp_code: 'E1' }), 'duplicate');
    });

    test('changing someone to another person’s email or code is refused on update', async (t) => {
      const w = await world(t);
      await rejectsWith(upsert(w, w.hr, { id: w.e2.id, email: 'eve.one@example.com' }), 'duplicate');
      await rejectsWith(upsert(w, w.hr, { id: w.e2.id, emp_code: 'E1' }), 'duplicate');
    });

    test('re-saving a profile with its own email and code is fine', async (t) => {
      const w = await world(t);
      await upsert(w, w.hr, { id: w.e1.id, email: 'eve.one@example.com', emp_code: 'E1', full_name: 'Eve One' });
    });
  });

  describe('email change and the Google link', () => {
    test('changing the email of a linked profile unlinks it, so the old Google account loses access', async (t) => {
      const w = await world(t);
      await upsert(w, w.hr, { id: w.e1.id, email: 'eve.new@example.com' });
      assert.equal((await profile(w.db, w.e1.id)).user_id, null);
      await rejectsWith(w.db.rpc(w.e1, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31' }), 'not_registered');
      await rejectsWith(w.db.rpc(w.e1, 'link_profile'), 'not_registered');
    });

    test('the new email then links on its first Google login', async (t) => {
      const w = await world(t);
      await upsert(w, w.hr, { id: w.e1.id, email: 'eve.new@example.com' });
      const g = await w.db.addUser({ email: 'eve.new@example.com' });
      assert.equal((await w.db.rpc(g, 'link_profile')).id, w.e1.id);
    });

    test('saving the same email again, or only changing its letter case or spaces, keeps the link', async (t) => {
      const w = await world(t);
      await upsert(w, w.hr, { id: w.e1.id, email: 'eve.one@example.com', full_name: 'Eve A' });
      await upsert(w, w.hr, { id: w.e1.id, email: ' Eve.One@Example.com ', full_name: 'Eve B' });
      assert.equal((await profile(w.db, w.e1.id)).user_id, w.e1.sub);
    });

    test('changing other fields never unlinks', async (t) => {
      const w = await world(t);
      await addDepartments(w.db, "Z");  // slice L: a department comes from the list
      await upsert(w, w.hr, { id: w.e1.id, full_name: 'Eve C', department: 'Z', wfh_eligible: true });
      assert.equal((await profile(w.db, w.e1.id)).user_id, w.e1.sub);
    });
  });

  test('only HR may call it', async (t) => {
    const w = await world(t);
    await rejectsWith(upsert(w, w.sup, NEW), 'forbidden');
    await rejectsWith(upsert(w, w.e1, NEW), 'forbidden');
    await rejectsWith(upsert(w, w.e1, { id: w.e1.id, full_name: 'Self Edit' }), 'forbidden');
    await rejectsWith(upsert(w, w.stranger, NEW), 'not_registered');
    await rejectsWith(upsert(w, w.off, NEW), 'inactive');
    await denied(upsert(w, 'anon', NEW));
  });
});

describe('set_active', { skip: SKIP }, () => {
  const setActive = (w, who, p, a) => w.db.rpc(who, 'set_active', { p_profile: p.id, p_active: a });

  test('HR deactivates a person (soft delete): the row stays, their access stops, their history stays', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, '2026-12-01', 'P');
    await setActive(w, w.hr, w.e1, false);
    assert.equal((await profile(w.db, w.e1.id)).active, false);
    await rejectsWith(w.db.rpc(w.e1, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31' }), 'inactive');
    await rejectsWith(w.db.rpc(w.e1, 'link_profile'), 'inactive');
    assert.deepEqual((await w.db.rpc(w.hr, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31', p_employee: w.e1.id })).map((r) => r.status), ['P']);
  });

  test('HR restores a deactivated person', async (t) => {
    const w = await world(t);
    await setActive(w, w.hr, w.off, true);
    assert.deepEqual(await w.db.rpc(w.off, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31' }), []);
  });

  test('writes one active_change audit row with different old and new values', async (t) => {
    const w = await world(t);
    await setActive(w, w.hr, w.e1, false);
    const [a, ...rest] = await w.db.auditFor(w.e1, 'active_change');
    assert.equal(rest.length, 0);
    assert.equal(a.changed_by, w.hr.id);
    assert.ok(a.old_value && a.new_value && a.old_value !== a.new_value);
  });

  test('the last active HR cannot be deactivated (last_hr), and stays active', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.hr2.id]);
    await rejectsWith(setActive(w, w.hr, w.hr, false), 'last_hr');
    assert.equal((await profile(w.db, w.hr.id)).active, true);
  });

  test('with two HR, one can go; then the other is the last and is protected', async (t) => {
    const w = await world(t);
    await setActive(w, w.hr, w.hr2, false);
    await rejectsWith(setActive(w, w.hr, w.hr, false), 'last_hr');
    await rejectsWith(w.db.rpc(w.hr2, 'get_audit', { p_from: '2026-12-01', p_to: '2026-12-31' }), 'inactive');
  });

  test('the guard only counts active HR: a deactivated HR does not count', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.hr2.id]);
    await rejectsWith(setActive(w, w.hr, w.hr, false), 'last_hr');
  });

  test('deactivating a non-HR is fine even when only one HR exists', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.hr2.id]);
    await setActive(w, w.hr, w.e1, false);
  });

  test('only HR may call it; unknown ids and null flags are invalid_input', async (t) => {
    const w = await world(t);
    await rejectsWith(setActive(w, w.sup, w.e1, false), 'forbidden');
    await rejectsWith(setActive(w, w.e1, w.e1, false), 'forbidden');
    await rejectsWith(w.db.rpc(w.hr, 'set_active', { p_profile: '00000000-0000-0000-0000-000000000000', p_active: false }), 'invalid_input');
    await rejectsWith(w.db.rpc(w.hr, 'set_active', { p_profile: w.e1.id, p_active: null }), 'invalid_input');
    await denied(w.db.rpc('anon', 'set_active', { p_profile: w.e1.id, p_active: false }));
  });
});

describe('set_role', { skip: SKIP }, () => {
  const setRole = (w, who, p, r) => w.db.rpc(who, 'set_role', { p_profile: p.id, p_role: r });

  test('HR promotes and demotes; each change is audited with the old and new role', async (t) => {
    const w = await world(t);
    await setRole(w, w.hr, w.e1, 'supervisor');
    await setRole(w, w.hr, w.e1, 'hr');
    assert.equal((await profile(w.db, w.e1.id)).role, 'hr');
    const rows = await w.db.auditFor(w.e1, 'role_change');
    assert.deepEqual(rows.map((r) => [r.old_value, r.new_value]), [['employee', 'supervisor'], ['supervisor', 'hr']]);
    assert.ok(rows.every((r) => r.changed_by === w.hr.id));
  });

  test('a new HR has HR powers at once; a demoted HR loses them at once', async (t) => {
    const w = await world(t);
    await setRole(w, w.hr, w.e1, 'hr');
    const around = { p_from: addDays(await w.db.today(), -1), p_to: addDays(await w.db.today(), 1) };
    const audit = await w.db.rpc(w.e1, 'get_audit', around);
    assert.ok(audit.some((r) => r.action === 'role_change'), 'the new HR can read the audit log');
    await setRole(w, w.hr, w.e1, 'employee');
    await rejectsWith(w.db.rpc(w.e1, 'get_audit', around), 'forbidden');
  });

  test('an unknown role name is invalid_input and changes nothing', async (t) => {
    const w = await world(t);
    for (const bad of ['admin', 'HR', '', null]) await rejectsWith(setRole(w, w.hr, w.e1, bad), 'invalid_input');
    assert.equal((await profile(w.db, w.e1.id)).role, 'employee');
  });

  test('the last active HR cannot be demoted (last_hr)', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.hr2.id]);
    await rejectsWith(setRole(w, w.hr, w.hr, 'employee'), 'last_hr');
    await rejectsWith(setRole(w, w.hr, w.hr, 'supervisor'), 'last_hr');
    assert.equal((await profile(w.db, w.hr.id)).role, 'hr');
  });

  test('with two active HR one can be demoted, then the other is protected', async (t) => {
    const w = await world(t);
    await setRole(w, w.hr, w.hr2, 'employee');
    await rejectsWith(setRole(w, w.hr, w.hr, 'employee'), 'last_hr');
  });

  test('a deactivated HR does not count as a remaining HR, and demoting them is allowed', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.hr2.id]);
    await setRole(w, w.hr, w.hr2, 'employee'); // allowed: they were not an active HR anyway
    await rejectsWith(setRole(w, w.hr, w.hr, 'employee'), 'last_hr');
  });

  test('team links stay when a supervisor is demoted and count again when they are promoted back', async (t) => {
    const w = await world(t);
    await setRole(w, w.hr, w.sup, 'employee');
    assert.equal((await profile(w.db, w.e1.id)).supervisor_id, w.sup.id, 'the link is kept');
    await rejectsWith(w.db.rpc(w.sup, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31', p_employee: w.e1.id }), 'forbidden');
    await setRole(w, w.hr, w.sup, 'supervisor');
    assert.deepEqual(await w.db.rpc(w.sup, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31', p_employee: w.e1.id }), []);
  });

  test('only HR may call it', async (t) => {
    const w = await world(t);
    await rejectsWith(setRole(w, w.sup, w.e1, 'supervisor'), 'forbidden');
    await rejectsWith(setRole(w, w.e1, w.e2, 'hr'), 'forbidden');
    await rejectsWith(w.db.rpc(w.hr, 'set_role', { p_profile: '00000000-0000-0000-0000-000000000000', p_role: 'hr' }), 'invalid_input');
    await denied(w.db.rpc('anon', 'set_role', { p_profile: w.e1.id, p_role: 'hr' }));
  });
});

describe('set_supervisor', { skip: SKIP }, () => {
  const setSup = (w, who, emp, sup) => w.db.rpc(who, 'set_supervisor', { p_employee: emp.id, p_supervisor: sup ? sup.id : null });
  const day = (w) => w.db.workday();

  test('HR assigns a supervisor: the supervisor can now mark that person, and it is audited as team_change', async (t) => {
    const w = await world(t);
    await rejectsWith(w.db.rpc(w.sup, 'save_day', { p_date: await day(w), p_rows: [row(w.e4, 'P')] }), 'forbidden');
    await setSup(w, w.hr, w.e4, w.sup);
    assert.equal((await w.db.rpc(w.sup, 'save_day', { p_date: await day(w), p_rows: [row(w.e4, 'P')] })).saved, 1);
    const [a, ...rest] = await w.db.auditFor(w.e4, 'team_change');
    assert.equal(rest.length, 0);
    assert.equal(a.changed_by, w.hr.id);
    assert.equal(a.new_value, w.sup.id);
  });

  test('null clears the supervisor: they lose access to that person', async (t) => {
    const w = await world(t);
    await setSup(w, w.hr, w.e1, null);
    assert.equal((await profile(w.db, w.e1.id)).supervisor_id, null);
    await rejectsWith(w.db.rpc(w.sup, 'save_day', { p_date: await day(w), p_rows: [row(w.e1, 'P')] }), 'forbidden');
  });

  test('moving a person to another supervisor moves the access', async (t) => {
    const w = await world(t);
    await setSup(w, w.hr, w.e1, w.sup2);
    await rejectsWith(w.db.rpc(w.sup, 'save_day', { p_date: await day(w), p_rows: [row(w.e1, 'P')] }), 'forbidden');
    assert.equal((await w.db.rpc(w.sup2, 'save_day', { p_date: await day(w), p_rows: [row(w.e1, 'P')] })).saved, 1);
  });

  test('the supervisor must be an active supervisor and not the employee (invalid_input)', async (t) => {
    const w = await world(t);
    await rejectsWith(setSup(w, w.hr, w.e1, w.e2), 'invalid_input'); // an employee is not a supervisor
    await rejectsWith(setSup(w, w.hr, w.e1, w.hr2), 'invalid_input'); // HR is not a supervisor role
    await rejectsWith(setSup(w, w.hr, w.sup, w.sup), 'invalid_input'); // not themselves
    await rejectsWith(w.db.rpc(w.hr, 'set_supervisor', { p_employee: w.e1.id, p_supervisor: '00000000-0000-0000-0000-000000000000' }), 'invalid_input');
    await w.db.rpc(w.hr, 'set_active', { p_profile: w.sup2.id, p_active: false });
    await rejectsWith(setSup(w, w.hr, w.e1, w.sup2), 'invalid_input'); // deactivated
    assert.equal((await profile(w.db, w.e1.id)).supervisor_id, w.sup.id, 'nothing changed');
  });

  test('an HR can never be put on a team', async (t) => {
    const w = await world(t);
    await rejectsWith(setSup(w, w.hr, w.hr2, w.sup), 'invalid_input');
    assert.equal((await profile(w.db, w.hr2.id)).supervisor_id, null);
  });

  test('two supervisors may not be on each other’s team (A under B, then B under A)', async (t) => {
    const w = await world(t);
    await setSup(w, w.hr, w.sup2, w.sup); // one direction is fine: Sia is on Sam's team
    assert.equal((await profile(w.db, w.sup2.id)).supervisor_id, w.sup.id);
    await rejectsWith(setSup(w, w.hr, w.sup, w.sup2), 'invalid_input'); // and not the other way round
    assert.equal((await profile(w.db, w.sup.id)).supervisor_id, null);
  });

  test('a supervisor is never their own supervisor, even through a one-step cycle', async (t) => {
    const w = await world(t);
    await rejectsWith(setSup(w, w.hr, w.sup, w.sup), 'invalid_input');
  });

  test('an unknown employee is invalid_input', async (t) => {
    const w = await world(t);
    await rejectsWith(w.db.rpc(w.hr, 'set_supervisor', { p_employee: '00000000-0000-0000-0000-000000000000', p_supervisor: w.sup.id }), 'invalid_input');
  });

  test('only HR may call it, not even a supervisor for their own team', async (t) => {
    const w = await world(t);
    await rejectsWith(setSup(w, w.sup, w.e4, w.sup), 'forbidden');
    await rejectsWith(setSup(w, w.sup, w.e1, null), 'forbidden');
    await rejectsWith(setSup(w, w.e1, w.e1, w.sup2), 'forbidden');
    await denied(w.db.rpc('anon', 'set_supervisor', { p_employee: w.e1.id, p_supervisor: null }));
  });
});
