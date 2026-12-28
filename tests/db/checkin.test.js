// check_in, check_out, get_checkins (docs/CONTRACT.md sections 6 and 8). Spec M: one switch, no lunch (tests/db/checkin_v2.test.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, HQ } from './harness.js';

// 04:00 UTC is 09:30 in India. All times below are UTC.
const AT = (hm, day = '2026-12-16') => `${day}T${hm}:00Z`;
const call = (w, who, name, iso) => w.db.withClock(iso, () => w.db.rpc(who, name));
const rows = (w, emp) => w.db.sql(`select att_date::text, check_in, lunch_start, lunch_end, check_out from public.checkins where employee_id = $1 order by att_date`, [emp.id]);

describe('check-in and check-out', { skip: SKIP }, () => {
  test('check_in stores the server time, marks P and writes one audit row by the employee', async (t) => {
    const w = await world(t);
    const r = await call(w, w.e1, 'check_in', AT('04:00'));
    assert.equal(r.att_date, '2026-12-16');
    assert.equal(Date.parse(r.check_in), Date.parse(AT('04:00')));
    assert.deepEqual([r.lunch_start, r.lunch_end, r.check_out], [null, null, null]);
    assert.ok(!('id' in r), 'no internal id in the reply');
    const marks = (await w.db.attendanceOf(w.e1)).filter((x) => x.att_date === '2026-12-16');
    assert.deepEqual(marks.map((x) => [x.status, x.marked_by]), [['P', w.e1.id]]);
    const audit = (await w.db.auditFor(w.e1, 'insert')).filter((x) => x.att_date === '2026-12-16');
    assert.deepEqual(audit.map((x) => [x.changed_by, x.new_value]), [[w.e1.id, 'P']]);
  });

  test('every role can check in for themselves', async (t) => {
    const w = await world(t);
    for (const who of [w.hr, w.sup, w.e2]) await call(w, who, 'check_in', AT('04:00'));
    assert.equal((await w.db.sql(`select count(*)::int as n from public.checkins`))[0].n, 3);
  });

  test('a mark that is already there stays (a supervisor marked A first), the check-in still counts', async (t) => {
    const w = await world(t);
    await w.db.withClock(AT('03:00'), () => w.db.rpc(w.sup, 'save_day', { p_date: '2026-12-16', p_rows: [{ employee_id: w.e1.id, status: 'A', note: 'late' }] }));
    await call(w, w.e1, 'check_in', AT('04:00'));
    const mark = (await w.db.attendanceOf(w.e1)).find((x) => x.att_date === '2026-12-16');
    assert.deepEqual([mark.status, mark.note, mark.marked_by], ['A', 'late', w.sup.id]);
    assert.equal((await rows(w, w.e1)).length, 1);
  });

  test('on a Sunday the times are kept but no attendance is marked and the comp-off balance does not move', async (t) => {
    const w = await world(t);
    // From 2026-12-18 a Sunday earns comp-off for labourers only (the owner, docs/orders/2026-12-17.md), so e1 is one here.
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.e1.id]);
    const r = await call(w, w.e1, 'check_in', AT('04:00', '2026-12-20')); // a Sunday
    assert.equal(r.att_date, '2026-12-20');
    assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    assert.equal((await w.db.auditFor(w.e1)).length, 0);
    const co = await w.db.rpc(w.e1, 'get_comp_off');
    assert.deepEqual([co[0].earned, co[0].balance], [0, 0]);
    // the day still runs: check-out works; only HR marks the Sunday afterwards (a supervisor gets off_day, the owner, 2026-12-16)
    await call(w, w.e1, 'check_out', AT('12:30', '2026-12-20'));
    const mark = (who) => w.db.withClock(AT('13:00', '2026-12-20'), () => w.db.rpc(who, 'save_day', { p_date: '2026-12-20', p_rows: [{ employee_id: w.e1.id, status: 'P' }] }));
    await rejectsWith(mark(w.sup), 'off_day');
    assert.deepEqual(await w.db.attendanceOf(w.e1), []);
    await mark(w.hr);
    assert.equal((await w.db.rpc(w.e1, 'get_comp_off'))[0].earned, 1);
  });

  test('a second check-in the same day is refused and changes nothing', async (t) => {
    const w = await world(t);
    await call(w, w.e1, 'check_in', AT('04:00'));
    await rejectsWith(call(w, w.e1, 'check_in', AT('05:00')), 'already_checked_in');
    const [r] = await rows(w, w.e1);
    assert.equal(Date.parse(r.check_in), Date.parse(AT('04:00')));
    assert.equal((await w.db.auditFor(w.e1)).filter((x) => x.att_date === '2026-12-16').length, 1);
  });

  test('the day: check in and check out with the server times; the lunch columns stay empty (spec M)', async (t) => {
    const w = await world(t);
    await call(w, w.e1, 'check_in', AT('03:40'));
    const r = await call(w, w.e1, 'check_out', AT('12:35'));
    assert.deepEqual([r.check_in, r.check_out].map((x) => Date.parse(x)), [AT('03:40'), AT('12:35')].map((x) => Date.parse(x)));
    assert.deepEqual([r.lunch_start, r.lunch_end, r.away_secs], [null, null, 0]);
  });

  describe('button order', () => {
    test('check-out before check-in is not_checked_in', async (t) => {
      const w = await world(t);
      await rejectsWith(call(w, w.e1, 'check_out', AT('04:00')), 'not_checked_in');
    });

    test('after check-out, check-out again is refused and check-in switches ON again (spec M)', async (t) => {
      const w = await world(t);
      await call(w, w.e1, 'check_in', AT('03:30'));
      await call(w, w.e1, 'check_out', AT('12:30'));
      await rejectsWith(call(w, w.e1, 'check_out', AT('12:31')), 'already_checked_out');
      assert.equal((await call(w, w.e1, 'check_in', AT('12:33'))).check_out, null);
    });
  });

  test('the day follows India time: 23:59 and 00:01 IST are two different days', async (t) => {
    const w = await world(t);
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.e1.id]);  // 23:59 is after 6:30 PM: labourers only,
    await w.db.addZone({ by: w.hr });                                                                 // inside a zone (spec M, H1)
    const at = { p_lat: HQ.lat, p_lng: HQ.lng, p_accuracy: 20 };
    await w.db.withClock(AT('18:29'), () => w.db.rpc(w.e1, 'check_in', at)); // 23:59 on the 16th in India
    await w.db.withClock(AT('18:31'), () => w.db.rpc(w.e1, 'check_in', at)); // 00:01 on the 17th in India
    assert.deepEqual((await rows(w, w.e1)).map((r) => r.att_date), ['2026-12-16', '2026-12-17']);
  });

  test('people who are not registered or are deactivated are refused', async (t) => {
    const w = await world(t);
    await rejectsWith(call(w, w.stranger, 'check_in', AT('04:00')), 'not_registered');
    await rejectsWith(call(w, w.off, 'check_in', AT('04:00')), 'inactive');
    assert.equal((await w.db.sql(`select count(*)::int as n from public.checkins`))[0].n, 0);
  });

  test('check-in counts against the write budget: the 31st write in a minute is rate_limited', async (t) => {
    const w = await world(t);
    for (let i = 0; i < 30; i++) await w.db.rpc(w.sup, 'save_day', { p_date: await w.db.workday(), p_rows: [{ employee_id: w.e1.id, status: 'P' }] });
    await rejectsWith(w.db.rpc(w.sup, 'check_in'), 'rate_limited');
  });

  test('Sunday is decided by the India date, not the UTC date', async (t) => {
    const w = await world(t);
    // 00:01 on Sunday the 20th in India, still Saturday in UTC: staff are refused (the owner, 2026-12-16), a labourer checks in
    await rejectsWith(call(w, w.e1, 'check_in', AT('18:31', '2026-12-19')), 'sunday_closed');
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.e4.id]);
    const sat = await call(w, w.e4, 'check_in', AT('18:31', '2026-12-19'));
    assert.equal(sat.att_date, '2026-12-20');
    assert.deepEqual(await w.db.attendanceOf(w.e4), [], 'a Sunday in India marks nothing');
    const mon = await call(w, w.e2, 'check_in', AT('18:31', '2026-12-20')); // 00:01 on Monday the 21st in India, still Sunday in UTC
    assert.equal(mon.att_date, '2026-12-21');
    assert.deepEqual((await w.db.attendanceOf(w.e2)).map((m) => [m.att_date, m.status]), [['2026-12-21', 'P']], 'a Monday in India is marked P');
  });

  test('after midnight India time check-out gets not_checked_in; the old day stays ON (the night close ends it)', async (t) => {
    const w = await world(t);
    await call(w, w.e1, 'check_in', AT('04:00'));
    await rejectsWith(call(w, w.e1, 'check_out', AT('18:31')), 'not_checked_in'); // 00:01 on the 17th
    const [r] = await rows(w, w.e1);
    assert.deepEqual([r.att_date, r.check_out], ['2026-12-16', null]);
  });

  test('the time-order and position checks on checkins have names, and checkins has a date index', async (t) => {
    const w = await world(t);
    const names = (await w.db.sql(`select conname from pg_constraint where conrelid = 'public.checkins'::regclass and contype = 'c' order by 1`)).map((r) => r.conname);
    assert.deepEqual(names, ['checkins_away_secs_check', 'checkins_in_accuracy_m_check', 'checkins_in_lat_check', 'checkins_in_lng_check',
      'checkins_lunch_end_after_start', 'checkins_lunch_start_after_in', 'checkins_out_after_in_and_lunch', 'checkins_position_whole']);  // spec N: in_*
    const idx = await w.db.sql(`select indexdef from pg_indexes where schemaname = 'public' and indexname = 'checkins_date_idx'`);
    assert.match(idx[0].indexdef, /\(att_date\)/);
  });

  describe('rate limits', () => {
    // 30 real writes (corrections on 30 different day/field pairs) use up the minute's write budget.
    const burn = async (w, who) => {
      await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [who.id]); // the days include a Sunday (sunday_closed for staff)
      let n = 0;
      for (let d = 0; n < 30; d++) for (const field of ['check_in', 'check_out']) {
        if (n < 30) { await w.db.withClock('2026-12-16T13:00:00Z', () => w.db.rpc(who, 'request_correction', { p: { att_date: `2026-12-${String(15 - d).padStart(2, '0')}`, field, time: '09:00', reason: 'x' } })); n++; }
      }
    };
    for (const name of ['check_out']) {
      test(`${name} counts against the write budget: the 31st write in a minute is rate_limited`, async (t) => {
        const w = await world(t);
        await burn(w, w.e1);
        await rejectsWith(call(w, w.e1, name, '2026-12-16T13:00:00Z'), 'rate_limited');
      });
    }

    test('get_checkins counts against the read budget: the 61st read in a minute is rate_limited', async (t) => {
      const w = await world(t);
      const read = () => w.db.rpc(w.e1, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31' });
      for (let i = 0; i < 60; i++) await read();
      await rejectsWith(read(), 'rate_limited');
    });
  });

  describe('get_checkins', () => {
    const seed = async (w) => {
      for (const who of [w.e1, w.e2, w.e4, w.sup]) await call(w, who, 'check_in', AT('04:00'));
    };
    const ids = (r) => r.map((x) => x.employee_id).sort();

    test('an employee reads only their own; asking for someone else is forbidden', async (t) => {
      const w = await world(t);
      await seed(w);
      assert.deepEqual(ids(await w.db.rpc(w.e1, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31' })), [w.e1.id]);
      await rejectsWith(w.db.rpc(w.e1, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31', p_employee: w.e2.id }), 'forbidden');
    });

    test('a supervisor reads themselves and their own team, not another team', async (t) => {
      const w = await world(t);
      await seed(w);
      assert.deepEqual(ids(await w.db.rpc(w.sup, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31' })), [w.e1.id, w.e2.id, w.sup.id].sort());
      await rejectsWith(w.db.rpc(w.sup, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31', p_employee: w.e4.id }), 'forbidden');
    });

    test('HR reads everyone; the range is respected; a bad range is refused', async (t) => {
      const w = await world(t);
      await seed(w);
      assert.equal((await w.db.rpc(w.hr, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31' })).length, 4);
      assert.deepEqual(await w.db.rpc(w.hr, 'get_checkins', { p_from: '2026-12-17', p_to: '2026-12-31' }), []);
      await rejectsWith(w.db.rpc(w.hr, 'get_checkins', { p_from: '2026-12-31', p_to: '2026-12-01' }), 'range_too_large');
      await rejectsWith(w.db.rpc(w.hr, 'get_checkins', { p_from: null, p_to: '2026-12-01' }), 'invalid_input');
    });

    test('the reply has the contract shape and no internal id', async (t) => {
      const w = await world(t);
      await call(w, w.e1, 'check_in', AT('04:00'));
      const [r] = await w.db.rpc(w.e1, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31' });
      assert.deepEqual(Object.keys(r).sort(), ['att_date', 'auto_out', 'away_secs', 'check_in', 'check_out', 'employee_id', 'lunch_end', 'lunch_start']);
    });
  });
});
