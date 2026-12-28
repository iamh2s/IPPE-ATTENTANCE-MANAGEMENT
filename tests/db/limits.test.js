// Rate limits and size caps (docs/CONTRACT.md section 9; numbers live at the top of supabase/schema.sql).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, row, addDays } from './harness.js';

const WRITE_LIMIT = 30; // calls per user per minute
const READ_LIMIT = 60;
const MAX_ROWS = 500;

// n successful calls, then the next one must fail with rate_limited.
async function hitLimit(call, n) {
  for (let i = 0; i < n; i++) await call(i);
  await rejectsWith(call(n), 'rate_limited');
}

describe('write RPCs share one limit: 30 calls per user per minute', { skip: SKIP }, () => {
  const writes = {
    save_day: (w, who, today) => (i) => w.db.rpc(who, 'save_day', { p_date: today, p_rows: [row(w.e1, i % 2 ? 'A' : 'P')] }),
    upsert_employee: (w, who) => (i) => w.db.rpc(who, 'upsert_employee', { p: { id: w.e1.id, full_name: `Eve ${i}` } }),
    set_active: (w, who) => () => w.db.rpc(who, 'set_active', { p_profile: w.e1.id, p_active: true }),
    set_role: (w, who) => () => w.db.rpc(who, 'set_role', { p_profile: w.e1.id, p_role: 'employee' }),
    set_supervisor: (w, who) => () => w.db.rpc(who, 'set_supervisor', { p_employee: w.e1.id, p_supervisor: w.sup.id }),
    upsert_status_code: (w, who) => (i) => w.db.rpc(who, 'upsert_status_code', { p: { code: 'P', label: `Present ${i}` } }),
  };
  for (const [name, make] of Object.entries(writes)) {
    test(`${name}: the 31st call in a minute is rate_limited`, async (t) => {
      const w = await world(t);
      const hr = await w.db.addPerson({ role: 'hr' }); // a fresh user, so a limit shared between RPCs cannot hide anything
      await hitLimit(make(w, hr, await w.db.workday()), WRITE_LIMIT);
    });
  }

  test('a rate limited save_day changes nothing', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const hr = await w.db.addPerson({ role: 'hr' });
    for (let i = 0; i < WRITE_LIMIT; i++) await w.db.rpc(hr, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P')] });
    await rejectsWith(w.db.rpc(hr, 'save_day', { p_date: today, p_rows: [row(w.e1, 'A'), row(w.e2, 'A')] }), 'rate_limited');
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((r) => r.status), ['P']);
    assert.deepEqual(await w.db.attendanceOf(w.e2), []);
  });

  test('the limit is per user: someone else is not affected', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    await hitLimit(writes.save_day(w, w.hr, today), WRITE_LIMIT);
    assert.equal((await w.db.rpc(w.hr2, 'save_day', { p_date: today, p_rows: [row(w.e2, 'P')] })).saved, 1);
    assert.equal((await w.db.rpc(w.sup, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P')] })).saved, 1);
  });

  test('the window slides: after a minute passes the user can call again', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const call = writes.save_day(w, w.hr, today);
    await hitLimit(call, WRITE_LIMIT);
    await w.db.ageRateLog('2 minutes');
    assert.equal((await call(1)).deleted, 0);
  });
});

describe('read RPCs share one limit: 60 calls per user per minute', { skip: SKIP }, () => {
  const reads = {
    get_attendance: (w, who) => () => w.db.rpc(who, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31' }),
    get_comp_off: (w, who) => () => w.db.rpc(who, 'get_comp_off'),
    get_audit: (w, who) => () => w.db.rpc(who, 'get_audit', { p_from: '2026-12-01', p_to: '2026-12-31' }),
  };
  for (const [name, make] of Object.entries(reads)) {
    test(`${name}: the 61st call in a minute is rate_limited`, async (t) => {
      const w = await world(t);
      const hr = await w.db.addPerson({ role: 'hr' });
      await hitLimit(make(w, hr), READ_LIMIT);
    });
  }

  test('employees are limited too', async (t) => {
    const w = await world(t);
    await hitLimit(reads.get_attendance(w, w.e1), READ_LIMIT);
    assert.deepEqual(await reads.get_attendance(w, w.e2)(), []);
  });
});

describe('rate classes: all writes share one budget, all reads another', { skip: SKIP }, () => {
  const writeCalls = (w, who, today) => [
    () => w.db.rpc(who, 'save_day', { p_date: today, p_rows: [row(w.e1, 'P')] }),
    () => w.db.rpc(who, 'upsert_employee', { p: { id: w.e1.id, full_name: 'D' } }),
    () => w.db.rpc(who, 'set_active', { p_profile: w.e1.id, p_active: true }),
    () => w.db.rpc(who, 'set_role', { p_profile: w.e1.id, p_role: 'employee' }),
    () => w.db.rpc(who, 'set_supervisor', { p_employee: w.e1.id, p_supervisor: w.sup.id }),
    () => w.db.rpc(who, 'upsert_status_code', { p: { code: 'P', label: 'Present' } }),
  ];
  const readCalls = (w, who) => [
    () => w.db.rpc(who, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-31' }),
    () => w.db.rpc(who, 'get_comp_off'),
    () => w.db.rpc(who, 'get_audit', { p_from: '2026-12-01', p_to: '2026-12-31' }),
  ];

  test('30 writes spread over all six write RPCs use up the budget: the 31st of any of them is rate_limited', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const hr = await w.db.addPerson({ role: 'hr' });
    const calls = writeCalls(w, hr, today);
    for (let i = 0; i < WRITE_LIMIT; i++) await calls[i % calls.length]();
    for (const call of calls) await rejectsWith(call(), 'rate_limited');
  });

  test('so cycling through the write RPCs does not give 6 x 30 calls', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const hr = await w.db.addPerson({ role: 'hr' });
    const calls = writeCalls(w, hr, today);
    let ok = 0;
    for (let i = 0; i < 6 * WRITE_LIMIT; i++) {
      try { await calls[i % calls.length](); ok++; } catch (e) { assert.equal(e.message, 'rate_limited'); }
    }
    assert.equal(ok, WRITE_LIMIT);
  });

  test('60 reads spread over get_attendance, get_comp_off and get_audit use up the read budget', async (t) => {
    const w = await world(t);
    const hr = await w.db.addPerson({ role: 'hr' });
    const calls = readCalls(w, hr);
    for (let i = 0; i < READ_LIMIT; i++) await calls[i % calls.length]();
    for (const call of calls) await rejectsWith(call(), 'rate_limited');
  });

  test('writes and reads are separate budgets: exhausting one leaves the other open', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const hr = await w.db.addPerson({ role: 'hr' });
    const writes = writeCalls(w, hr, today);
    const reads = readCalls(w, hr);
    for (let i = 0; i < WRITE_LIMIT; i++) await writes[0]();
    await rejectsWith(writes[0](), 'rate_limited');
    for (let i = 0; i < READ_LIMIT; i++) await reads[0]();   // reads still have all 60
    await rejectsWith(reads[0](), 'rate_limited');
    await rejectsWith(writes[1](), 'rate_limited');           // and writes stay blocked
    await w.db.ageRateLog('2 minutes');
    await writes[0]();
    await reads[0]();
  });

  test('the budget is per user', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const a = await w.db.addPerson({ role: 'hr' });
    const b = await w.db.addPerson({ role: 'hr' });
    const calls = writeCalls(w, a, today);
    for (let i = 0; i < WRITE_LIMIT; i++) await calls[0]();
    await rejectsWith(calls[1](), 'rate_limited');
    await writeCalls(w, b, today)[1]();
  });
});

describe('size caps', { skip: SKIP }, () => {
  const bulk = (w, n) => w.db.sql(
    `insert into public.profiles (email, full_name, emp_code)
     select 'bulk' || g || '@example.com', 'Bulk ' || g, 'B' || g from generate_series(1, $1::int) g returning id`,
    [n],
  );

  test('save_day takes up to 500 rows and refuses 501 (too_many_rows), saving nothing', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const ids = (await bulk(w, MAX_ROWS + 1)).map((r) => r.id);
    const rows = (n) => ids.slice(0, n).map((id) => ({ employee_id: id, status: 'P', note: null }));
    await rejectsWith(w.db.rpc(w.hr, 'save_day', { p_date: today, p_rows: rows(MAX_ROWS + 1) }), 'too_many_rows');
    assert.equal((await w.db.sql(`select count(*)::int as n from public.attendance`))[0].n, 0);
    assert.deepEqual(await w.db.rpc(w.hr, 'save_day', { p_date: today, p_rows: rows(MAX_ROWS) }), { saved: MAX_ROWS, deleted: 0 });
    assert.equal((await w.db.sql(`select count(*)::int as n from public.attendance`))[0].n, MAX_ROWS);
  });

  test('read ranges: 366 days pass, 367 do not (get_attendance and get_audit)', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    const from = addDays(today, -400);
    await rejectsWith(w.db.rpc(w.hr, 'get_attendance', { p_from: from, p_to: addDays(from, 367) }), 'range_too_large');
    assert.deepEqual(await w.db.rpc(w.hr, 'get_attendance', { p_from: from, p_to: addDays(from, 366) }), []);
    await rejectsWith(w.db.rpc(w.hr, 'get_audit', { p_from: from, p_to: addDays(from, 367) }), 'range_too_large');
    assert.deepEqual(await w.db.rpc(w.hr, 'get_audit', { p_from: from, p_to: addDays(from, 366) }), []);
  });

  test('a year of marking for one person comes back whole through get_attendance (no silent 1000 row cut)', async (t) => {
    const w = await world(t);
    const today = await w.db.workday();
    await w.db.sql(
      `insert into public.attendance (employee_id, att_date, status)
       select $1, $2::date - g, 'P' from generate_series(0, 365) g`,
      [w.e1.id, today],
    );
    const rows = await w.db.rpc(w.e1, 'get_attendance', { p_from: addDays(today, -365), p_to: today });
    assert.equal(rows.length, 366);
  });

  test('HR reading 120 people for a month returns every row (the API cap is 1000 rows, the RPC returns one value)', async (t) => {
    const w = await world(t);
    const ids = (await bulk(w, 120)).map((r) => r.id);
    await w.db.sql(
      `insert into public.attendance (employee_id, att_date, status)
       select p, '2026-12-01'::date + d, 'P' from unnest($1::uuid[]) p cross join generate_series(0, 29) d`,
      [`{${ids.join(',')}}`],
    );
    const rows = await w.db.rpc(w.hr, 'get_attendance', { p_from: '2026-12-01', p_to: '2026-12-30' });
    assert.equal(rows.length, 120 * 30);
  });
});
