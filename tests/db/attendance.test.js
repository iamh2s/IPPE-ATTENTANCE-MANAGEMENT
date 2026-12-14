// save_day and get_attendance (docs/CONTRACT.md section 6).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, row, addDays } from './harness.js';

const save = (w, who, date, rows) => w.db.rpc(who, 'save_day', { p_date: date, p_rows: rows });
const get = (w, who, from, to, emp) => w.db.rpc(who, 'get_attendance', { p_from: from, p_to: to, ...(emp ? { p_employee: emp.id } : {}) });

describe('save_day', { skip: SKIP }, () => {
  test('HR saves rows for several people and gets {saved, deleted}; rows carry marked_by and note', async (t) => {
    const w = await world(t);
    const day = await w.db.today();
    const r = await save(w, w.hr, day, [row(w.e1, 'P'), row(w.e4, 'A', 'sick call')]);
    assert.deepEqual(r, { saved: 2, deleted: 0 });
    const [a] = await w.db.attendanceOf(w.e1);
    assert.deepEqual({ ...a }, { att_date: day, status: 'P', note: null, marked_by: w.hr.id });
    const [b] = await w.db.attendanceOf(w.e4);
    assert.deepEqual({ status: b.status, note: b.note, marked_by: b.marked_by }, { status: 'A', note: 'sick call', marked_by: w.hr.id });
  });

  test('saving the same payload again is safe: still one row per person and day', async (t) => {
    const w = await world(t);
    const day = await w.db.today();
    const rows = [row(w.e1, 'P'), row(w.e2, 'OD')];
    await save(w, w.hr, day, rows);
    const again = await save(w, w.hr, day, rows);
    assert.equal(again.deleted, 0);
    assert.equal((await w.db.attendanceOf(w.e1)).length, 1);
    assert.equal((await w.db.attendanceOf(w.e2)).length, 1);
    assert.equal((await w.db.attendanceOf(w.e1))[0].status, 'P');
  });

  test('changing a status overwrites the row, records who changed it and moves updated_at', async (t) => {
    const w = await world(t);
    const day = await w.db.today();
    await save(w, w.hr, day, [row(w.e1, 'A')]);
    const [{ t: before }] = await w.db.sql(`select updated_at::text as t from public.attendance where employee_id = $1`, [w.e1.id]);
    await save(w, w.sup, day, [row(w.e1, 'P', 'came late')]);
    const rows = await w.db.attendanceOf(w.e1);
    assert.equal(rows.length, 1);
    assert.deepEqual({ status: rows[0].status, note: rows[0].note, marked_by: rows[0].marked_by }, { status: 'P', note: 'came late', marked_by: w.sup.id });
    const [{ t: after }] = await w.db.sql(`select updated_at::text as t from public.attendance where employee_id = $1`, [w.e1.id]);
    assert.notEqual(after, before);
  });

  test('every status code is accepted for a normal employee except WFH', async (t) => {
    const w = await world(t);
    const day = await w.db.today();
    const codes = ['P', 'A', 'OD', 'PERM', 'HL', 'CL', 'SL', 'LOP', 'CO', 'HOL'];
    for (const [i, code] of codes.entries()) assert.equal((await save(w, w.hr, addDays(day, -i), [row(w.e1, code)])).saved, 1, code);
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((r) => r.status).sort(), [...codes].sort());
  });

  test('note: 500 characters are fine, 501 are refused and nothing is saved', async (t) => {
    const w = await world(t);
    const day = await w.db.today();
    assert.equal((await save(w, w.hr, day, [row(w.e1, 'P', 'x'.repeat(500))])).saved, 1);
    await rejectsWith(save(w, w.hr, addDays(day, -1), [row(w.e1, 'P', 'x'.repeat(501))]), 'invalid_input');
    assert.equal((await w.db.attendanceOf(w.e1)).length, 1);
  });

  describe('delete (status null)', () => {
    test('HR deletes an existing row; deleting a missing row reports 0', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await save(w, w.hr, day, [row(w.e1, 'P')]);
      assert.deepEqual(await save(w, w.hr, day, [row(w.e1, null)]), { saved: 0, deleted: 1 });
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
      assert.deepEqual(await save(w, w.hr, day, [row(w.e1, null)]), { saved: 0, deleted: 0 });
    });

    test('a supervisor may not delete, even for their own team', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await save(w, w.hr, day, [row(w.e1, 'P')]);
      await rejectsWith(save(w, w.sup, day, [row(w.e1, null)]), 'forbidden');
      assert.equal((await w.db.attendanceOf(w.e1)).length, 1);
    });

    test('an employee may not delete or save anything', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await save(w, w.hr, day, [row(w.e1, 'P')]);
      await rejectsWith(save(w, w.e1, day, [row(w.e1, null)]), 'forbidden');
      await rejectsWith(save(w, w.e1, day, [row(w.e1, 'P')]), 'forbidden');
      await rejectsWith(save(w, w.e1, day, [row(w.e2, 'P')]), 'forbidden');
    });
  });

  describe('status codes', () => {
    test('an unknown code, a lower case code and a deactivated code are unknown_code', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'ZZZ')]), 'unknown_code');
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'p')]), 'unknown_code');
      await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'SL', active: false } });
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'SL')]), 'unknown_code');
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    });

    test('WFH: HR may set it for an eligible employee only', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      assert.equal((await save(w, w.hr, day, [row(w.wfh, 'WFH')])).saved, 1);
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'WFH')]), 'wfh_not_allowed');
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    });

    test('WFH: a supervisor may never set it, even for an eligible team member', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await rejectsWith(save(w, w.sup, day, [row(w.wfh, 'WFH')]), 'forbidden');
      assert.deepEqual(await w.db.attendanceOf(w.wfh), []);
    });

    test('WFH eligibility is checked when saving: switching it off blocks the next WFH save', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.wfh.id, wfh_eligible: false } });
      await rejectsWith(save(w, w.hr, day, [row(w.wfh, 'WFH')]), 'wfh_not_allowed');
    });
  });

  describe('supervisor scope', () => {
    test('can mark own team members', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      assert.deepEqual(await save(w, w.sup, day, [row(w.e1, 'P'), row(w.e2, 'A'), row(w.wfh, 'OD')]), { saved: 3, deleted: 0 });
    });

    test('cannot mark someone else’s team, an unassigned employee, an HR, or another supervisor', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      for (const target of [w.e4, w.free, w.hr, w.sup2]) await rejectsWith(save(w, w.sup, day, [row(target, 'P')]), 'forbidden');
    });

    test('cannot mark themselves', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.sup, await w.db.today(), [row(w.sup, 'P')]), 'forbidden');
      assert.deepEqual(await w.db.attendanceOf(w.sup), []);
    });

    test('a deactivated team member cannot be marked', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.sup, await w.db.today(), [row(w.off, 'P')]), 'invalid_input');
    });

    test('all or nothing: one forbidden row in the batch saves nothing', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.sup, await w.db.today(), [row(w.e1, 'P'), row(w.e2, 'P'), row(w.e4, 'P')]), 'forbidden');
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
      assert.deepEqual(await w.db.attendanceOf(w.e2), []);
    });

    test('a supervisor demoted to employee can no longer mark the team; promoted back they can', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'employee' });
      await rejectsWith(save(w, w.sup, day, [row(w.e1, 'P')]), 'forbidden');
      await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'supervisor' });
      assert.equal((await save(w, w.sup, day, [row(w.e1, 'P')])).saved, 1);
    });
  });

  describe('all or nothing for HR too', () => {
    test('a bad code in the last row undoes the earlier saves', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.hr, await w.db.today(), [row(w.e1, 'P'), row(w.e2, 'ZZZ')]), 'unknown_code');
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    });

    test('a bad row after a delete undoes the delete', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await save(w, w.hr, day, [row(w.e1, 'P')]);
      await rejectsWith(save(w, w.hr, day, [row(w.e1, null), row(w.e2, 'WFH')]), 'wfh_not_allowed');
      assert.equal((await w.db.attendanceOf(w.e1)).length, 1);
    });

    test('no audit rows are left by a failed save', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.hr, await w.db.today(), [row(w.e1, 'P'), row(w.e2, 'ZZZ')]), 'unknown_code');
      assert.deepEqual(await w.db.auditFor(w.e1), []);
    });
  });

  describe('who may call', () => {
    test('a Google user without a profile gets not_registered, a deactivated user gets inactive, anon is denied', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await rejectsWith(save(w, w.stranger, day, [row(w.e1, 'P')]), 'not_registered');
      await rejectsWith(save(w, w.off, day, [row(w.e1, 'P')]), 'inactive');
      await denied(save(w, 'anon', day, [row(w.e1, 'P')]));
    });

    test('a deactivated HR loses access immediately', async (t) => {
      const w = await world(t);
      await w.db.rpc(w.hr, 'set_active', { p_profile: w.hr2.id, p_active: false });
      await rejectsWith(save(w, w.hr2, await w.db.today(), [row(w.e1, 'P')]), 'inactive');
    });
  });

  describe('input checks', () => {
    test('p_date must be within 366 days of today', async (t) => {
      const w = await world(t);
      const today = await w.db.today();
      for (const ok of [addDays(today, 366), addDays(today, -366), today]) assert.equal((await save(w, w.hr, ok, [row(w.e1, 'P')])).saved, 1, ok);
      for (const bad of [addDays(today, 367), addDays(today, -367), '1999-01-01']) await rejectsWith(save(w, w.hr, bad, [row(w.e1, 'P')]), 'invalid_input');
      await rejectsWith(save(w, w.hr, null, [row(w.e1, 'P')]), 'invalid_input');
    });

    test('p_rows must be a non-empty JSON array', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      // a JS string passed to a jsonb argument is raw JSON text, so a JSON string value must be stringified
      for (const bad of [[], {}, null, JSON.stringify('P'), 5]) await rejectsWith(save(w, w.hr, day, bad), 'invalid_input');
    });

    test('an unknown, malformed or missing employee id is invalid_input', async (t) => {
      const w = await world(t);
      const day = await w.db.today();
      await rejectsWith(save(w, w.hr, day, [{ employee_id: '00000000-0000-0000-0000-000000000000', status: 'P' }]), 'invalid_input');
      await rejectsWith(save(w, w.hr, day, [{ employee_id: 'not-a-uuid', status: 'P' }]), 'invalid_input');
      await rejectsWith(save(w, w.hr, day, [{ status: 'P' }]), 'invalid_input');
    });

    test('a deactivated employee cannot be marked, not even by HR', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.hr, await w.db.today(), [row(w.off, 'P')]), 'invalid_input');
    });
  });
});

describe('get_attendance', { skip: SKIP }, () => {
  // Superuser-seeded fixture: Dec 2026, spread over people.
  const seed = async (w) => {
    await w.db.seedAttendance(w.e1, '2026-12-01', 'P');
    await w.db.seedAttendance(w.e1, '2026-12-02', 'A', 'sick');
    await w.db.seedAttendance(w.e2, '2026-12-01', 'OD');
    await w.db.seedAttendance(w.e4, '2026-12-01', 'P');
    await w.db.seedAttendance(w.free, '2026-12-03', 'CL');
    await w.db.seedAttendance(w.sup, '2026-12-01', 'P');
    await w.db.seedAttendance(w.hr, '2026-12-01', 'P');
  };
  const ids = (rows) => new Set(rows.map((r) => r.employee_id));

  test('employee gets only their own rows', async (t) => {
    const w = await world(t);
    await seed(w);
    const rows = await get(w, w.e1, '2026-12-01', '2026-12-31');
    assert.equal(rows.length, 2);
    assert.deepEqual([...ids(rows)], [w.e1.id]);
  });

  test('supervisor gets self and team rows, never other teams, unassigned staff or HR', async (t) => {
    const w = await world(t);
    await seed(w);
    const rows = await get(w, w.sup, '2026-12-01', '2026-12-31');
    assert.deepEqual(ids(rows), new Set([w.sup.id, w.e1.id, w.e2.id]));
  });

  test('HR gets everyone', async (t) => {
    const w = await world(t);
    await seed(w);
    assert.equal((await get(w, w.hr, '2026-12-01', '2026-12-31')).length, 7);
  });

  test('rows are ordered by date, then employee id, and the range includes both ends', async (t) => {
    const w = await world(t);
    await seed(w);
    const rows = await get(w, w.hr, '2026-12-01', '2026-12-02');
    assert.equal(rows.length, 6);
    const key = (r) => `${r.att_date} ${r.employee_id}`;
    assert.deepEqual(rows.map(key), rows.map(key).sort());
    assert.equal(rows.at(-1).att_date, '2026-12-02');
    assert.equal((await get(w, w.hr, '2026-12-03', '2026-12-03')).length, 1);
    assert.deepEqual(await get(w, w.hr, '2026-11-01', '2026-11-30'), []);
  });

  test('p_employee filters; asking for someone outside your scope is forbidden', async (t) => {
    const w = await world(t);
    await seed(w);
    assert.equal((await get(w, w.e1, '2026-12-01', '2026-12-31', w.e1)).length, 2);
    await rejectsWith(get(w, w.e1, '2026-12-01', '2026-12-31', w.e2), 'forbidden');
    await rejectsWith(get(w, w.e1, '2026-12-01', '2026-12-31', w.sup), 'forbidden');
    assert.equal((await get(w, w.sup, '2026-12-01', '2026-12-31', w.e2)).length, 1);
    await rejectsWith(get(w, w.sup, '2026-12-01', '2026-12-31', w.e4), 'forbidden');
    await rejectsWith(get(w, w.sup, '2026-12-01', '2026-12-31', w.hr), 'forbidden');
    assert.equal((await get(w, w.hr, '2026-12-01', '2026-12-31', w.e4)).length, 1);
  });

  test('a row has exactly the contract fields, with a plain YYYY-MM-DD date', async (t) => {
    const w = await world(t);
    await seed(w);
    const [r] = await get(w, w.e1, '2026-12-02', '2026-12-02');
    assert.deepEqual(Object.keys(r).sort(), ['att_date', 'employee_id', 'marked_by', 'note', 'status', 'updated_at']);
    assert.equal(r.att_date, '2026-12-02');
    assert.equal(r.status, 'A');
    assert.equal(r.note, 'sick');
    assert.equal(r.marked_by, null); // seeded by the SQL editor
    assert.ok(!Number.isNaN(Date.parse(r.updated_at)));
  });

  test('no rows gives an empty JSON array, not null', async (t) => {
    const w = await world(t);
    assert.deepEqual(await get(w, w.e1, '2026-01-01', '2026-01-31'), []);
  });

  test('the range must be forward and at most 366 days', async (t) => {
    const w = await world(t);
    await rejectsWith(get(w, w.hr, '2026-12-31', '2026-12-01'), 'range_too_large');
    assert.deepEqual(await get(w, w.hr, '2026-01-01', '2026-01-01'), []);
    assert.deepEqual(await get(w, w.hr, '2026-01-01', addDays('2026-01-01', 366)), []);
    await rejectsWith(get(w, w.hr, '2026-01-01', addDays('2026-01-01', 367)), 'range_too_large');
    await rejectsWith(get(w, w.hr, '2000-01-01', '2026-12-31'), 'range_too_large');
  });

  test('not_registered, inactive and anon', async (t) => {
    const w = await world(t);
    await rejectsWith(get(w, w.stranger, '2026-12-01', '2026-12-31'), 'not_registered');
    await rejectsWith(get(w, w.off, '2026-12-01', '2026-12-31'), 'inactive');
    await denied(get(w, 'anon', '2026-12-01', '2026-12-31'));
  });

  test('an employee moved to another supervisor disappears from the old one and appears for the new one', async (t) => {
    const w = await world(t);
    await seed(w);
    await w.db.rpc(w.hr, 'set_supervisor', { p_employee: w.e1.id, p_supervisor: w.sup2.id });
    assert.ok(!ids(await get(w, w.sup, '2026-12-01', '2026-12-31')).has(w.e1.id));
    assert.ok(ids(await get(w, w.sup2, '2026-12-01', '2026-12-31')).has(w.e1.id));
  });
});
