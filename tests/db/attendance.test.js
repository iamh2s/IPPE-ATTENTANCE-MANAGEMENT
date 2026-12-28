// save_day and get_attendance (docs/CONTRACT.md section 6).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, denied, SKIP, row, addDays } from './harness.js';

const save = (w, who, date, rows) => w.db.rpc(who, 'save_day', { p_date: date, p_rows: rows });
const get = (w, who, from, to, emp) => w.db.rpc(who, 'get_attendance', { p_from: from, p_to: to, ...(emp ? { p_employee: emp.id } : {}) });

describe('save_day', { skip: SKIP }, () => {
  test('HR saves rows for several people and gets {saved, deleted}; rows carry marked_by and note', async (t) => {
    const w = await world(t);
    const day = await w.db.workday();
    const r = await save(w, w.hr, day, [row(w.e1, 'P'), row(w.e4, 'A', 'sick call')]);
    assert.deepEqual(r, { saved: 2, deleted: 0 });
    const [a] = await w.db.attendanceOf(w.e1);
    assert.deepEqual({ ...a }, { att_date: day, status: 'P', note: null, marked_by: w.hr.id });
    const [b] = await w.db.attendanceOf(w.e4);
    assert.deepEqual({ status: b.status, note: b.note, marked_by: b.marked_by }, { status: 'A', note: 'sick call', marked_by: w.hr.id });
  });

  test('saving the same payload again is safe: still one row per person and day', async (t) => {
    const w = await world(t);
    const day = await w.db.workday();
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
    const day = await w.db.workday();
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
    const day = await w.db.workday();
    const codes = ['P', 'A', 'OD', 'PERM', 'HL', 'CL', 'SL', 'LOP', 'CO', 'HOL'];
    for (const [i, code] of codes.entries()) assert.equal((await save(w, w.hr, addDays(day, -i), [row(w.e1, code)])).saved, 1, code);
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((r) => r.status).sort(), [...codes].sort());
  });

  test('note: 500 characters are fine, 501 are refused and nothing is saved', async (t) => {
    const w = await world(t);
    const day = await w.db.workday();
    assert.equal((await save(w, w.hr, day, [row(w.e1, 'P', 'x'.repeat(500))])).saved, 1);
    await rejectsWith(save(w, w.hr, addDays(day, -1), [row(w.e1, 'P', 'x'.repeat(501))]), 'invalid_input');
    assert.equal((await w.db.attendanceOf(w.e1)).length, 1);
  });

  describe('delete (status null)', () => {
    test('HR deletes an existing row; deleting a missing row reports 0', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await save(w, w.hr, day, [row(w.e1, 'P')]);
      assert.deepEqual(await save(w, w.hr, day, [row(w.e1, null)]), { saved: 0, deleted: 1 });
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
      assert.deepEqual(await save(w, w.hr, day, [row(w.e1, null)]), { saved: 0, deleted: 0 });
    });

    test('a supervisor may not delete, even for their own team', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await save(w, w.hr, day, [row(w.e1, 'P')]);
      await rejectsWith(save(w, w.sup, day, [row(w.e1, null)]), 'forbidden');
      assert.equal((await w.db.attendanceOf(w.e1)).length, 1);
    });

    test('an employee may not delete or save anything', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await save(w, w.hr, day, [row(w.e1, 'P')]);
      await rejectsWith(save(w, w.e1, day, [row(w.e1, null)]), 'forbidden');
      await rejectsWith(save(w, w.e1, day, [row(w.e1, 'P')]), 'forbidden');
      await rejectsWith(save(w, w.e1, day, [row(w.e2, 'P')]), 'forbidden');
    });
  });

  describe('status codes', () => {
    test('an unknown code, a lower case code and a deactivated code are unknown_code', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'ZZZ')]), 'unknown_code');
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'p')]), 'unknown_code');
      await w.db.rpc(w.hr, 'upsert_status_code', { p: { code: 'SL', active: false } });
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'SL')]), 'unknown_code');
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    });

    test('WFH: HR may set it for an eligible employee only', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      assert.equal((await save(w, w.hr, day, [row(w.wfh, 'WFH')])).saved, 1);
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'WFH')]), 'wfh_not_allowed');
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    });

    test('WFH: a supervisor may never set it, even for an eligible team member', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await rejectsWith(save(w, w.sup, day, [row(w.wfh, 'WFH')]), 'forbidden');
      assert.deepEqual(await w.db.attendanceOf(w.wfh), []);
    });

    test('WFH eligibility is checked when saving: switching it off blocks the next WFH save', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await w.db.rpc(w.hr, 'upsert_employee', { p: { id: w.wfh.id, wfh_eligible: false } });
      await rejectsWith(save(w, w.hr, day, [row(w.wfh, 'WFH')]), 'wfh_not_allowed');
    });
  });

  describe('supervisor scope', () => {
    test('can mark own team members', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      assert.deepEqual(await save(w, w.sup, day, [row(w.e1, 'P'), row(w.e2, 'A'), row(w.wfh, 'OD')]), { saved: 3, deleted: 0 });
    });

    test('cannot mark someone else’s team, an unassigned employee, an HR, or another supervisor', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      for (const target of [w.e4, w.free, w.hr, w.sup2]) await rejectsWith(save(w, w.sup, day, [row(target, 'P')]), 'forbidden');
    });

    test('cannot mark themselves', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.sup, await w.db.workday(), [row(w.sup, 'P')]), 'forbidden');
      assert.deepEqual(await w.db.attendanceOf(w.sup), []);
      // Defence in depth: even if bad data (SQL editor) made a supervisor their own supervisor, they still cannot mark themselves.
      await w.db.sql(`update public.profiles set supervisor_id = id where id = $1`, [w.sup.id]);
      await rejectsWith(save(w, w.sup, await w.db.workday(), [row(w.sup, 'P')]), 'forbidden');
      assert.deepEqual(await w.db.attendanceOf(w.sup), []);
    });

    test('a deactivated team member cannot be marked', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.sup, await w.db.workday(), [row(w.off, 'P')]), 'invalid_input');
    });

    test('all or nothing: one forbidden row in the batch saves nothing', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.sup, await w.db.workday(), [row(w.e1, 'P'), row(w.e2, 'P'), row(w.e4, 'P')]), 'forbidden');
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
      assert.deepEqual(await w.db.attendanceOf(w.e2), []);
    });

    test('a supervisor demoted to employee can no longer mark the team; promoted back they can', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'employee' });
      await rejectsWith(save(w, w.sup, day, [row(w.e1, 'P')]), 'forbidden');
      await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'supervisor' });
      assert.equal((await save(w, w.sup, day, [row(w.e1, 'P')])).saved, 1);
    });
  });

  describe('date window (today is Asia/Kolkata)', () => {
    // Sundays are HR's, so the supervisor-window tests pin the clock to a Wednesday (today - 7 is then a Wednesday too).
    const WED = '2026-12-16T06:00:00Z';

    test('a supervisor can save from today - 7 up to today, both ends included', async (t) => {
      const w = await world(t);
      await w.db.withClock(WED, async () => {
        const today = await w.db.today();
        for (const d of [today, addDays(today, -1), addDays(today, -7)]) assert.equal((await save(w, w.sup, d, [row(w.e1, 'P')])).saved, 1, d);
      });
    });

    test('a supervisor outside that window gets date_locked and nothing is saved or audited', async (t) => {
      const w = await world(t);
      const today = await w.db.today();
      for (const d of [addDays(today, -8), addDays(today, 1), addDays(today, -30), addDays(today, -366), addDays(today, 366)]) {
        await rejectsWith(save(w, w.sup, d, [row(w.e1, 'P')]), 'date_locked');
      }
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
      assert.deepEqual(await w.db.auditFor(w.e1), []);
    });

    test('a supervisor cannot edit an old row either, so history stays as HR left it', async (t) => {
      const w = await world(t);
      const old = addDays(await w.db.today(), -30);
      await w.db.seedAttendance(w.e1, old, 'A');
      await rejectsWith(save(w, w.sup, old, [row(w.e1, 'P')]), 'date_locked');
      assert.equal((await w.db.attendanceOf(w.e1))[0].status, 'A');
    });

    test('HR keeps the full window: -8, +1, and exactly today +/- 366 work; 367 does not', async (t) => {
      const w = await world(t);
      const today = await w.db.today();
      for (const d of [addDays(today, -8), addDays(today, 1), addDays(today, -366), addDays(today, 366)]) assert.equal((await save(w, w.hr, d, [row(w.e1, 'P')])).saved, 1, d);
      for (const d of [addDays(today, -367), addDays(today, 367)]) await rejectsWith(save(w, w.hr, d, [row(w.e1, 'P')]), 'invalid_input');
    });

    test('a supervisor in a locked window still gets the other errors first for non-supervisors: an employee is forbidden, not date_locked', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.e1, addDays(await w.db.today(), -30), [row(w.e1, 'P')]), 'forbidden');
    });

    // Pin the clock to 00:30 IST on 15 Dec, which is still 14 Dec in UTC: "today" must be the 15th.
    const NIGHT = '2026-12-14T19:00:00Z';

    test('at 00:30 IST (still yesterday in UTC) a supervisor can mark the Indian date, and the lock follows India', async (t) => {
      const w = await world(t);
      await w.db.withClock(NIGHT, async () => {
        assert.equal(await w.db.today(), '2026-12-15');
        for (const d of ['2026-12-15', '2026-12-08']) assert.equal((await save(w, w.sup, d, [row(w.e1, 'P')])).saved, 1, d);
        for (const d of ['2026-12-16', '2026-12-07']) await rejectsWith(save(w, w.sup, d, [row(w.e1, 'P')]), 'date_locked');
      });
    });

    test('at 00:30 IST HR can reach today +/- 366 counted from the Indian date', async (t) => {
      const w = await world(t);
      await w.db.withClock(NIGHT, async () => {
        for (const d of ['2027-12-16', '2025-12-14']) assert.equal((await save(w, w.hr, d, [row(w.e1, 'P')])).saved, 1, d);
        for (const d of ['2027-12-17', '2025-12-13']) await rejectsWith(save(w, w.hr, d, [row(w.e1, 'P')]), 'invalid_input');
      });
    });

    // The window must follow Asia/Kolkata, not the database session's time zone. At any moment at least one of
    // these zones has a calendar date different from India's, so a window built on current_date fails here.
    const ZONES = ['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Pago_Pago', 'Pacific/Kiritimati'];
    const saveIn = (w, who, tz, date, rows) =>
      w.db.as(who, async (tx) => {
        await tx.sql(`set local time zone '${tz}'`);
        return (await tx.sql(`select public.save_day($1::date, $2::jsonb) as r`, [date, JSON.stringify(rows)]))[0].r;
      });

    for (const tz of ZONES) {
      test(`the supervisor window is the same with the session time zone set to ${tz}`, async (t) => {
        const w = await world(t);
        await w.db.withClock(WED, async () => {
          const today = await w.db.today();
          for (const d of [today, addDays(today, -7)]) assert.equal((await saveIn(w, w.sup, tz, d, [row(w.e1, 'P')])).saved >= 0, true, d);
          for (const d of [addDays(today, 1), addDays(today, -8)]) await rejectsWith(saveIn(w, w.sup, tz, d, [row(w.e1, 'P')]), 'date_locked');
        });
      });

      test(`HR's +/- 366 day window is the same with the session time zone set to ${tz}`, async (t) => {
        const w = await world(t);
        const today = await w.db.today();
        for (const d of [addDays(today, 366), addDays(today, -366)]) assert.equal((await saveIn(w, w.hr, tz, d, [row(w.e1, 'P')])).saved, 1, d);
        for (const d of [addDays(today, 367), addDays(today, -367)]) await rejectsWith(saveIn(w, w.hr, tz, d, [row(w.e1, 'P')]), 'invalid_input');
      });
    }
  });

  describe('all or nothing for HR too', () => {
    test('a bad code in the last row undoes the earlier saves', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.hr, await w.db.workday(), [row(w.e1, 'P'), row(w.e2, 'ZZZ')]), 'unknown_code');
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    });

    test('a bad row after a delete undoes the delete', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await save(w, w.hr, day, [row(w.e1, 'P')]);
      await rejectsWith(save(w, w.hr, day, [row(w.e1, null), row(w.e2, 'WFH')]), 'wfh_not_allowed');
      assert.equal((await w.db.attendanceOf(w.e1)).length, 1);
    });

    test('no audit rows are left by a failed save', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.hr, await w.db.workday(), [row(w.e1, 'P'), row(w.e2, 'ZZZ')]), 'unknown_code');
      assert.deepEqual(await w.db.auditFor(w.e1), []);
    });
  });

  describe('who may call', () => {
    test('a Google user without a profile gets not_registered, a deactivated user gets inactive, anon is denied', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await rejectsWith(save(w, w.stranger, day, [row(w.e1, 'P')]), 'not_registered');
      await rejectsWith(save(w, w.off, day, [row(w.e1, 'P')]), 'inactive');
      await denied(save(w, 'anon', day, [row(w.e1, 'P')]));
    });

    test('a deactivated HR loses access immediately', async (t) => {
      const w = await world(t);
      await w.db.rpc(w.hr, 'set_active', { p_profile: w.hr2.id, p_active: false });
      await rejectsWith(save(w, w.hr2, await w.db.workday(), [row(w.e1, 'P')]), 'inactive');
    });

    test('nobody marks or clears their own day, HR included; HR marks another HR (security Medium)', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await rejectsWith(save(w, w.hr, day, [row(w.hr, 'P')]), 'forbidden');
      await rejectsWith(save(w, w.hr, day, [row(w.e1, 'P'), row(w.hr, 'P')]), 'forbidden');  // in a batch too, all or nothing
      assert.deepEqual(await w.db.attendanceOf(w.e1), []);
      await save(w, w.hr2, day, [row(w.hr, 'CL')]);
      await rejectsWith(save(w, w.hr, day, [row(w.hr, null)]), 'forbidden');  // clearing their own CL would give the day back
      assert.equal((await w.db.attendanceOf(w.hr))[0].status, 'CL');
      assert.deepEqual(await save(w, w.hr, day, [row(w.hr2, 'P')]), { saved: 1, deleted: 0 });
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
      const day = await w.db.workday();
      // a JS string passed to a jsonb argument is raw JSON text, so a JSON string value must be stringified
      for (const bad of [[], {}, null, JSON.stringify('P'), 5]) await rejectsWith(save(w, w.hr, day, bad), 'invalid_input');
    });

    test('an unknown, malformed or missing employee id is invalid_input', async (t) => {
      const w = await world(t);
      const day = await w.db.workday();
      await rejectsWith(save(w, w.hr, day, [{ employee_id: '00000000-0000-0000-0000-000000000000', status: 'P' }]), 'invalid_input');
      await rejectsWith(save(w, w.hr, day, [{ employee_id: 'not-a-uuid', status: 'P' }]), 'invalid_input');
      await rejectsWith(save(w, w.hr, day, [{ status: 'P' }]), 'invalid_input');
    });

    test('a deactivated employee cannot be marked, not even by HR', async (t) => {
      const w = await world(t);
      await rejectsWith(save(w, w.hr, await w.db.workday(), [row(w.off, 'P')]), 'invalid_input');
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

describe('save_day: only a changed note is checked for plain text', { skip: SKIP }, () => {
  const DAY = '2026-12-16';
  test('a stored note with a tab does not block changing only the status; changing it to a bad value is refused', async (t) => {
    const w = await world(t);
    await w.db.seedAttendance(w.e1, DAY, 'P', 'old\tnote');
    assert.deepEqual(await save(w, w.hr, DAY, [row(w.e1, 'A', 'old\tnote')]), { saved: 1, deleted: 0 });
    const m = (await w.db.attendanceOf(w.e1))[0];
    assert.deepEqual([m.status, m.note], ['A', 'old\tnote']);
    await rejectsWith(save(w, w.hr, DAY, [row(w.e1, 'A', 'new\tbad')]), 'invalid_input');
    assert.equal((await w.db.attendanceOf(w.e1))[0].note, 'old\tnote');
  });
  test('a new row with a bad note is still refused', async (t) => {
    const w = await world(t);
    await rejectsWith(save(w, w.hr, DAY, [row(w.e1, 'P', 'a\tb')]), 'invalid_input');
  });
});
