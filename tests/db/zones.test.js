// Zones: table, get_zones, upsert_zone, check_in(lat, lng, accuracy), ping_location (docs/CONTRACT.md sections 6 to 8).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, denied, SKIP, SCHEMA_FILE, HQ, north, east } from './harness.js';

// 2026-12-16 is a Wednesday, 2026-12-20 a Sunday. 04:00 UTC is 09:30 in India.
const AT = (hms, day = '2026-12-16') => `${day}T${hms}Z`;
const ms = (x) => (x == null ? null : new Date(x).getTime());
const at = (w, iso, fn) => w.db.withClock(iso, fn);
const checkIn = (w, who, iso, pos = {}) => at(w, iso, () => w.db.rpc(who, 'check_in', pos.lat === undefined && pos.acc === undefined ? {} : { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null, p_accuracy: pos.acc ?? null }));
const ping = (w, who, iso, pos) => at(w, iso, () => w.db.rpc(who, 'ping_location', { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null, p_accuracy: pos.acc ?? 20 }));
const here = (p, acc = 20) => ({ lat: p.lat, lng: p.lng, acc });
const checkins = (w, emp) => w.db.sql(`select * from public.checkins where employee_id = $1 order by att_date`, [emp.id]);
const marks = (w, emp) => w.db.sql(`select att_date::text, status, marked_by from public.attendance where employee_id = $1 order by att_date`, [emp.id]);
const R150 = 150;

/** An 'everyone' zone by HR at the office. */
const office = (w, extra = {}) => w.db.addZone({ by: w.hr, name: 'Head office', ...HQ, radius_m: R150, scope: 'everyone', ...extra });
/** A team zone by supervisor `by`, at the office. */
const teamZone = (w, by, extra = {}) => w.db.addZone({ by, name: `${by.profile.full_name} site`, ...HQ, radius_m: R150, scope: 'team', ...extra });

describe('private.dist_m (haversine, metres, R = 6371008.8)', { skip: SKIP }, () => {
  const dist = async (w, a, b) => (await w.db.sql(`select private.dist_m($1::float8, $2::float8, $3::float8, $4::float8) as d`, [a.lat, a.lng, b.lat, b.lng]))[0].d;

  test('known distances: a quarter and half of the great circle, one degree, the same point', async (t) => {
    const w = await world(t);
    const R = 6371008.8;
    const close = (got, want, tol = 1e-6) => assert.ok(Math.abs(got - want) < tol * Math.max(1, want), `got ${got}, want ${want}`);
    close(await dist(w, { lat: 0, lng: 0 }, { lat: 0, lng: 90 }), (Math.PI / 2) * R);
    close(await dist(w, { lat: 90, lng: 0 }, { lat: -90, lng: 0 }), Math.PI * R);
    close(await dist(w, { lat: 0, lng: 0 }, { lat: 1, lng: 0 }), (Math.PI / 180) * R);
    assert.equal(await dist(w, HQ, HQ), 0);
  });

  test('it wraps across the antimeridian and is symmetric', async (t) => {
    const w = await world(t);
    const d = await dist(w, { lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 });
    assert.ok(Math.abs(d - (Math.PI / 180) * 6371008.8) < 0.001, `got ${d}`);
    assert.equal(await dist(w, HQ, north(HQ, 500)), await dist(w, north(HQ, 500), HQ));
  });

  test('the test helpers place points exactly: 149 m north is 149 m, 151 m east is 151 m', async (t) => {
    const w = await world(t);
    assert.ok(Math.abs((await dist(w, HQ, north(HQ, 149))) - 149) < 1e-6);
    assert.ok(Math.abs((await dist(w, HQ, east(HQ, 151))) - 151) < 1e-4);
  });
});

describe('check_in with a position', { skip: SKIP }, () => {
  test('1 m inside the radius is in, 1 m outside is out_of_zone (north and east)', async (t) => {
    const w = await world(t);
    await office(w);
    const inside = await checkIn(w, w.e1, AT('04:00'), here(north(HQ, R150 - 1)));
    assert.equal(inside.zone_name, 'Head office');
    await rejectsWith(checkIn(w, w.e2, AT('04:00'), here(north(HQ, R150 + 1))), 'out_of_zone');
    assert.equal((await checkIn(w, w.e4, AT('04:00'), here(east(HQ, R150 - 1)))).zone_name, 'Head office');
    await rejectsWith(checkIn(w, w.free, AT('04:00'), here(east(HQ, R150 + 1))), 'out_of_zone');
  });

  test('each zone has its own radius: 100 m and 2000 m work at their edge', async (t) => {
    const w = await world(t);
    await office(w, { name: 'Small', radius_m: 100 });
    await rejectsWith(checkIn(w, w.e1, AT('04:00'), here(north(HQ, 101))), 'out_of_zone');
    assert.ok(await checkIn(w, w.e1, AT('04:00'), here(north(HQ, 99))));
    await w.db.sql(`update public.zones set radius_m = 2000`);
    assert.ok(await checkIn(w, w.e2, AT('04:00'), here(north(HQ, 1999))));
    await rejectsWith(checkIn(w, w.e4, AT('04:00'), here(north(HQ, 2001))), 'out_of_zone');
  });

  test('inside: P is marked, the zone and last_inside_at are stored, the reply has the agreed shape', async (t) => {
    const w = await world(t);
    const z = await office(w);
    const r = await checkIn(w, w.e1, AT('04:00'), here(north(HQ, 50)));
    assert.deepEqual(Object.keys(r).sort(), ['att_date', 'auto_out', 'check_in', 'check_out', 'employee_id', 'first_out_at', 'in_zone_id', 'last_inside_at', 'lunch_end', 'lunch_start', 'zone_name']);
    assert.deepEqual([r.in_zone_id, r.zone_name, r.auto_out, r.first_out_at, r.check_out], [Number(z.id), 'Head office', false, null, null]);
    assert.equal(ms(r.last_inside_at), ms(AT('04:00')));
    assert.deepEqual((await marks(w, w.e1)).map((m) => m.status), ['P']);
  });

  test('out_of_zone writes nothing: no check-in row, no attendance, no audit; the same person can then check in from inside', async (t) => {
    const w = await world(t);
    await office(w);
    await rejectsWith(checkIn(w, w.e1, AT('04:00'), here(north(HQ, 900))), 'out_of_zone');
    assert.deepEqual(await checkins(w, w.e1), []);
    assert.deepEqual(await marks(w, w.e1), []);
    assert.deepEqual(await w.db.auditFor(w.e1), []);
    assert.ok(await checkIn(w, w.e1, AT('04:05'), here(HQ)));
  });

  test('already_checked_in still comes first, from anywhere', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await rejectsWith(checkIn(w, w.e1, AT('05:00'), here(north(HQ, 5000))), 'already_checked_in');
  });

  test('the nearest applicable zone wins when several contain the point', async (t) => {
    const w = await world(t);
    const a = await office(w, { name: 'A' });
    const b = await teamZone(w, w.sup, { name: 'B', ...north(HQ, 50), radius_m: 200 });
    const spot = here(north(HQ, 40)); // 40 m from A's centre, 10 m from B's
    const e1 = await checkIn(w, w.e1, AT('04:00'), spot);
    assert.deepEqual([e1.in_zone_id, e1.zone_name], [Number(b.id), 'B']);
    const e4 = await checkIn(w, w.e4, AT('04:00'), spot); // B is not on e4's team
    assert.deepEqual([e4.in_zone_id, e4.zone_name], [Number(a.id), 'A']);
  });

  test('refused: accuracy 151, accuracy missing, a missing coordinate, an impossible coordinate, a negative accuracy', async (t) => {
    const w = await world(t);
    await office(w);
    const bad = [
      { lat: HQ.lat, lng: HQ.lng, acc: 151 },
      { lat: HQ.lat, lng: HQ.lng },                  // accuracy null
      { lat: null, lng: HQ.lng, acc: 10 },
      { lat: HQ.lat, lng: null, acc: 10 },
      { lat: 91, lng: HQ.lng, acc: 10 },
      { lat: HQ.lat, lng: 181, acc: 10 },
      { lat: HQ.lat, lng: HQ.lng, acc: -1 },
    ];
    for (const pos of bad) {
      // checkIn() sends no arguments when lat and acc are both undefined; here at least one is defined or null on purpose
      const call = at(w, AT('04:00'), () => w.db.rpc(w.e1, 'check_in', { p_lat: pos.lat ?? null, p_lng: pos.lng ?? null, p_accuracy: pos.acc ?? null }));
      await rejectsWith(call, 'location_unclear');
    }
    assert.deepEqual(await checkins(w, w.e1), []);
    assert.ok(await checkIn(w, w.e1, AT('04:00'), here(HQ, 150)), 'accuracy 150 is still fine');
  });

  test('called with no position while a zone applies: location_unclear (the old no-argument call)', async (t) => {
    const w = await world(t);
    await office(w);
    await rejectsWith(checkIn(w, w.e1, AT('04:00')), 'location_unclear');
    assert.deepEqual(await checkins(w, w.e1), []);
  });

  test('a Sunday check-in inside the zone keeps the times and marks nothing; outside it is still refused', async (t) => {
    const w = await world(t);
    await office(w);
    const sunday = '2026-12-20';
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.e1.id]); // staff can't check in on a Sunday (sunday_closed)
    await rejectsWith(checkIn(w, w.e1, AT('04:00', sunday), here(north(HQ, 500))), 'out_of_zone');
    const r = await checkIn(w, w.e1, AT('04:00', sunday), here(HQ));
    assert.equal(r.att_date, sunday);
    assert.equal(ms(r.last_inside_at), ms(AT('04:00', sunday)));
    assert.deepEqual(await marks(w, w.e1), []);
    assert.deepEqual(await w.db.auditFor(w.e1), []);
    assert.deepEqual((await w.db.rpc(w.e1, 'get_comp_off'))[0], { employee_id: w.e1.id, earned: 0, used: 0, balance: 0 });
  });

  test('a mark a supervisor already made stays; the check-in still counts', async (t) => {
    const w = await world(t);
    await office(w);
    await at(w, AT('03:00'), () => w.db.rpc(w.sup, 'save_day', { p_date: '2026-12-16', p_rows: [{ employee_id: w.e1.id, status: 'A', note: 'late' }] }));
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    assert.deepEqual((await marks(w, w.e1)).map((m) => [m.status, m.marked_by]), [['A', w.sup.id]]);
  });
});

describe('which zones apply to whom', { skip: SKIP }, () => {
  const far = here(north(HQ, 5000));

  test('an HR zone (scope everyone) applies to every role, including HR and people with no supervisor', async (t) => {
    const w = await world(t);
    await office(w);
    for (const who of [w.hr, w.hr2, w.sup, w.sup2, w.e1, w.e4, w.free]) await rejectsWith(checkIn(w, who, AT('04:00'), far), 'out_of_zone');
    for (const who of [w.hr, w.sup, w.e1, w.free]) assert.ok(await checkIn(w, who, AT('04:00'), here(HQ)));
  });

  test("a supervisor's zone applies to their own team only", async (t) => {
    const w = await world(t);
    await teamZone(w, w.sup);
    for (const who of [w.e1, w.e2]) await rejectsWith(checkIn(w, who, AT('04:00'), far), 'out_of_zone');
    for (const who of [w.e4, w.free, w.hr]) assert.ok(await checkIn(w, who, AT('04:00')), 'no zone applies: no coordinates needed');
  });

  test("a supervisor's own zone does not apply to that supervisor", async (t) => {
    const w = await world(t);
    await teamZone(w, w.sup);
    assert.equal((await checkIn(w, w.sup, AT('04:00'))).zone_name, null);
    assert.deepEqual((await marks(w, w.sup)).map((m) => m.status), ['P']);
  });

  test("another supervisor's zone does not apply to my team", async (t) => {
    const w = await world(t);
    await teamZone(w, w.sup2);
    assert.ok(await checkIn(w, w.e1, AT('04:00')));            // e1 is on sup's team, not sup2's
    await rejectsWith(checkIn(w, w.e4, AT('04:00'), far), 'out_of_zone'); // e4 is on sup2's team
  });

  test('inactive zones are ignored', async (t) => {
    const w = await world(t);
    await office(w, { active: false });
    assert.ok(await checkIn(w, w.e1, AT('04:00')));
  });

  test('moving someone to another team moves which team zone applies; a demoted supervisor\'s zone stops applying', async (t) => {
    const w = await world(t);
    await teamZone(w, w.sup);
    await w.db.rpc(w.hr, 'set_supervisor', { p_employee: w.e1.id, p_supervisor: w.sup2.id });
    assert.ok(await checkIn(w, w.e1, AT('04:00')), 'sup\'s zone no longer applies to e1');
    await rejectsWith(checkIn(w, w.e2, AT('04:00'), far), 'out_of_zone');
    await w.db.rpc(w.hr, 'set_role', { p_profile: w.sup.id, p_role: 'employee' });
    assert.ok(await checkIn(w, w.e2, AT('04:00')), 'a demoted supervisor\'s zone does not bind the old team');
  });

  test('check_in has one signature: the no-argument call resolves to the new function', async (t) => {
    const w = await world(t);
    const fns = await w.db.sql(`select pg_get_function_arguments(p.oid) as a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'check_in'`);
    assert.equal(fns.length, 1);
    assert.match(fns[0].a, /p_lat double precision DEFAULT NULL.*p_lng double precision DEFAULT NULL.*p_accuracy double precision DEFAULT NULL/);
    assert.ok(await w.db.rpc(w.e1, 'check_in'));
  });
});

describe('people who may work from home (wfh_eligible)', { skip: SKIP }, () => {
  test('inside an applicable zone: P. Outside, with no position, or with a poor position: WFH. No refusals.', async (t) => {
    const w = await world(t);
    await office(w);
    const inside = await checkIn(w, w.wfh, AT('04:00', '2026-12-14'), here(HQ));
    assert.equal(inside.zone_name, 'Head office');
    await checkIn(w, w.wfh, AT('04:00', '2026-12-15'), here(north(HQ, 3000)));
    await checkIn(w, w.wfh, AT('04:00', '2026-12-16'));
    await checkIn(w, w.wfh, AT('04:00', '2026-12-17'), here(HQ, 500));
    assert.deepEqual((await marks(w, w.wfh)).map((m) => [m.att_date, m.status]),
      [['2026-12-14', 'P'], ['2026-12-15', 'WFH'], ['2026-12-16', 'WFH'], ['2026-12-17', 'WFH']]);
  });

  test('outside the zone they are checked in with no zone stored', async (t) => {
    const w = await world(t);
    await office(w);
    const r = await checkIn(w, w.wfh, AT('04:00'), here(north(HQ, 3000)));
    assert.deepEqual([r.in_zone_id, r.zone_name, r.last_inside_at], [null, null, null]);
  });

  test('with no zone applying they get P like everyone else', async (t) => {
    const w = await world(t);
    await checkIn(w, w.wfh, AT('04:00'));
    assert.deepEqual((await marks(w, w.wfh)).map((m) => m.status), ['P']);
  });

  test('on a Sunday nothing is marked, whatever the position', async (t) => {
    const w = await world(t);
    await office(w);
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id = $1`, [w.wfh.id]); // staff can't check in on a Sunday (sunday_closed)
    await checkIn(w, w.wfh, AT('04:00', '2026-12-20'), here(north(HQ, 3000)));
    assert.deepEqual(await marks(w, w.wfh), []);
  });
});

describe('ping_location', { skip: SKIP }, () => {
  const stored = async (w, emp) => (await checkins(w, emp))[0];

  test('before check-in: not_checked_in; yesterday\'s row does not count', async (t) => {
    const w = await world(t);
    await office(w);
    await rejectsWith(ping(w, w.e1, AT('04:00'), here(HQ)), 'not_checked_in');
    await checkIn(w, w.e1, AT('04:00', '2026-12-15'), here(HQ));
    await rejectsWith(ping(w, w.e1, AT('04:00'), here(HQ)), 'not_checked_in');
  });

  test('an inside ping sets last_inside_at and clears first_out_at; the reply has zone_name', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await ping(w, w.e1, AT('04:10'), here(north(HQ, 400)));
    assert.equal(ms((await stored(w, w.e1)).first_out_at), ms(AT('04:10')));
    const r = await ping(w, w.e1, AT('04:20'), here(north(HQ, 60)));
    assert.equal(ms(r.last_inside_at), ms(AT('04:20')));
    assert.equal(r.first_out_at, null);
    assert.equal(r.zone_name, 'Head office');
    assert.ok(!('id' in r));
  });

  test('one outside ping does not check out; a second one 60 s or more later does, stamped at the last time they were inside', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00:00'), here(HQ));
    await ping(w, w.e1, AT('05:00:00'), here(north(HQ, 10)));            // inside at 05:00
    const first = await ping(w, w.e1, AT('05:10:00'), here(north(HQ, 700))); // outside, first time
    assert.deepEqual([first.check_out, first.auto_out, ms(first.first_out_at)], [null, false, ms(AT('05:10:00'))]);
    const early = await ping(w, w.e1, AT('05:10:59'), here(north(HQ, 700))); // 59 s later: still waiting
    assert.deepEqual([early.check_out, early.auto_out], [null, false]);
    const last = await ping(w, w.e1, AT('05:11:00'), here(north(HQ, 700)));  // 60 s later
    assert.equal(ms(last.check_out), ms(AT('05:00:00')));
    assert.equal(last.auto_out, true);
    const after = await ping(w, w.e1, AT('05:30:00'), here(north(HQ, 700))); // already out: unchanged
    assert.deepEqual({ ...after, inside: null }, { ...last, inside: null });  // inside is null once out: nothing is judged
    assert.equal(after.inside, null);
  });

  test('coming back resets the wait: the clock starts again at the next outside ping', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await ping(w, w.e1, AT('05:00'), here(north(HQ, 700)));  // out
    await ping(w, w.e1, AT('05:01'), here(HQ));              // back in at 05:01
    assert.equal((await stored(w, w.e1)).first_out_at, null);
    await ping(w, w.e1, AT('05:03'), here(north(HQ, 700)));  // out again
    assert.equal((await stored(w, w.e1)).check_out, null);
    const r = await ping(w, w.e1, AT('05:04:30'), here(north(HQ, 700)));
    assert.equal(ms(r.check_out), ms(AT('05:01')));
  });

  test('with no last_inside_at on record the stamp falls back to the check-in time', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await w.db.sql(`update public.checkins set last_inside_at = null`); // a row made before zones existed
    await ping(w, w.e1, AT('04:30'), here(north(HQ, 700)));
    const r = await ping(w, w.e1, AT('04:40'), here(north(HQ, 700)));
    assert.equal(ms(r.check_out), ms(AT('04:00')));
  });

  test('pings during lunch are ignored, even bad ones', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await at(w, AT('07:00'), () => w.db.rpc(w.e1, 'start_lunch'));
    const before = await stored(w, w.e1);
    await ping(w, w.e1, AT('07:05'), here(north(HQ, 700)));
    await ping(w, w.e1, AT('07:10'), here(north(HQ, 700)));
    await ping(w, w.e1, AT('07:12'), { lat: null, lng: null, acc: 999 });
    assert.deepEqual(await stored(w, w.e1), before);
  });

  test('after lunch the stamp is never before lunch_end', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await at(w, AT('07:00'), () => w.db.rpc(w.e1, 'start_lunch'));
    await at(w, AT('07:45'), () => w.db.rpc(w.e1, 'end_lunch'));
    await ping(w, w.e1, AT('07:50'), here(north(HQ, 700)));
    const r = await ping(w, w.e1, AT('07:52'), here(north(HQ, 700)));
    assert.equal(ms(r.check_out), ms(AT('07:45')), 'last_inside_at (04:00) is older than lunch_end');
    assert.equal(r.auto_out, true);
  });

  test('an outside ping before lunch and one after lunch do NOT check the person out: the 60 s wait starts again after lunch', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await ping(w, w.e1, AT('05:00'), here(HQ));
    await ping(w, w.e1, AT('05:10'), here(north(HQ, 700)));   // outside just before lunch
    assert.equal(ms((await stored(w, w.e1)).first_out_at), ms(AT('05:10')));
    await at(w, AT('05:20'), () => w.db.rpc(w.e1, 'start_lunch'));
    assert.equal((await stored(w, w.e1)).first_out_at, null, 'start_lunch clears it');
    await at(w, AT('06:00'), () => w.db.rpc(w.e1, 'end_lunch'));
    const first = await ping(w, w.e1, AT('06:01'), here(north(HQ, 700)));  // outside, still walking back
    assert.deepEqual([first.check_out, first.auto_out, ms(first.first_out_at)], [null, false, ms(AT('06:01'))]);
    const second = await ping(w, w.e1, AT('06:01:30'), here(north(HQ, 700)));
    assert.equal(second.check_out, null);
  });

  test('after lunch two outside pings 60 s or more apart still check out, stamped no earlier than lunch_end', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await at(w, AT('05:20'), () => w.db.rpc(w.e1, 'start_lunch'));
    await at(w, AT('06:00'), () => w.db.rpc(w.e1, 'end_lunch'));
    await ping(w, w.e1, AT('06:01:00'), here(north(HQ, 700)));
    const r = await ping(w, w.e1, AT('06:02:00'), here(north(HQ, 700)));
    assert.deepEqual([ms(r.check_out), r.auto_out], [ms(AT('06:00')), true]);
  });

  test('end_lunch clears first_out_at too', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await at(w, AT('05:20'), () => w.db.rpc(w.e1, 'start_lunch'));
    await w.db.sql(`update public.checkins set first_out_at = $1`, [AT('05:30')]); // as if it had been left behind
    await at(w, AT('06:00'), () => w.db.rpc(w.e1, 'end_lunch'));
    assert.equal((await stored(w, w.e1)).first_out_at, null);
  });

  test('after lunch a later inside ping wins over lunch_end', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await at(w, AT('07:00'), () => w.db.rpc(w.e1, 'start_lunch'));
    await at(w, AT('07:45'), () => w.db.rpc(w.e1, 'end_lunch'));
    await ping(w, w.e1, AT('09:00'), here(HQ));
    await ping(w, w.e1, AT('09:10'), here(north(HQ, 700)));
    const r = await ping(w, w.e1, AT('09:12'), here(north(HQ, 700)));
    assert.equal(ms(r.check_out), ms(AT('09:00')));
  });

  test('a manual check-out wins: later pings change nothing', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await at(w, AT('12:00'), () => w.db.rpc(w.e1, 'check_out'));
    const before = await stored(w, w.e1);
    await ping(w, w.e1, AT('12:10'), here(north(HQ, 700)));
    await ping(w, w.e1, AT('12:12'), here(north(HQ, 700)));
    assert.deepEqual(await stored(w, w.e1), before);
    assert.equal(before.auto_out, false);
  });

  test('wfh_eligible people and people with no applicable zone are returned unchanged, even with a bad position', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.wfh, AT('04:00'), here(HQ));
    const before = await stored(w, w.wfh);
    await ping(w, w.wfh, AT('05:00'), here(north(HQ, 700)));
    await ping(w, w.wfh, AT('05:05'), here(north(HQ, 700)));
    await ping(w, w.wfh, AT('05:06'), { lat: null, lng: null, acc: 999 });
    assert.deepEqual(await stored(w, w.wfh), before);

    await w.db.sql(`update public.zones set active = false`);
    await checkIn(w, w.e1, AT('04:00'));
    const b1 = await stored(w, w.e1);
    await ping(w, w.e1, AT('05:00'), { lat: null, lng: null, acc: 999 });
    await ping(w, w.e1, AT('05:01'), here(north(HQ, 700)));
    await ping(w, w.e1, AT('05:03'), here(north(HQ, 700)));
    assert.deepEqual(await stored(w, w.e1), b1);
  });

  test('a bad position is location_unclear and changes nothing', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await ping(w, w.e1, AT('05:00'), here(north(HQ, 700)));
    const before = await stored(w, w.e1);
    for (const pos of [{ lat: HQ.lat, lng: HQ.lng, acc: 151 }, { lat: null, lng: HQ.lng, acc: 10 }, { lat: 95, lng: HQ.lng, acc: 10 }, { lat: HQ.lat, lng: HQ.lng, acc: -5 }]) {
      await rejectsWith(at(w, AT('05:10'), () => w.db.rpc(w.e1, 'ping_location', { p_lat: pos.lat, p_lng: pos.lng, p_accuracy: pos.acc })), 'location_unclear');
    }
    assert.deepEqual(await stored(w, w.e1), before);
  });

  test('a ping with a missing accuracy is location_unclear', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await rejectsWith(at(w, AT('05:00'), () => w.db.rpc(w.e1, 'ping_location', { p_lat: HQ.lat, p_lng: HQ.lng, p_accuracy: null })), 'location_unclear');
  });

  test('pings use the write budget: the 31st write in a minute is rate_limited', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    for (let i = 0; i < 29; i++) await ping(w, w.e1, AT('04:01'), here(HQ)); // the check-in was the first write
    await rejectsWith(ping(w, w.e1, AT('04:01'), here(HQ)), 'rate_limited');
  });

  test('anyone not registered or deactivated is refused', async (t) => {
    const w = await world(t);
    await rejectsWith(ping(w, w.stranger, AT('04:00'), here(HQ)), 'not_registered');
    await rejectsWith(ping(w, w.off, AT('04:00'), here(HQ)), 'inactive');
  });
});

describe('get_zones and upsert_zone', { skip: SKIP }, () => {
  const zoneKeys = ['active', 'can_edit', 'created_by', 'created_by_name', 'id', 'lat', 'lng', 'name', 'radius_m', 'scope'];
  const up = (w, who, p) => w.db.rpc(who, 'upsert_zone', { p });
  const get = (w, who) => w.db.rpc(who, 'get_zones');
  const audit = (w) => w.db.sql(`select changed_by, action, employee_id, old_value, new_value from public.attendance_audit where action = 'zone_change' order by id`);

  test('HR creates an everyone zone with the defaults; the reply has the agreed shape', async (t) => {
    const w = await world(t);
    const z = await up(w, w.hr, { name: '  Head office ', lat: HQ.lat, lng: HQ.lng });
    assert.deepEqual(Object.keys(z).sort(), zoneKeys);
    assert.deepEqual({ ...z, id: typeof z.id }, { id: 'number', name: 'Head office', lat: HQ.lat, lng: HQ.lng, radius_m: 150, scope: 'everyone', active: true, created_by: w.hr.id, created_by_name: 'Hana HR', can_edit: true });
  });

  test('a supervisor creates a team zone', async (t) => {
    const w = await world(t);
    const z = await up(w, w.sup, { name: 'Branch', lat: 12.9, lng: 80.1, radius_m: 300 });
    assert.deepEqual([z.scope, z.created_by, z.radius_m, z.can_edit], ['team', w.sup.id, 300, true]);
  });

  test('employees are forbidden to read and to write; so is a deactivated or unknown user', async (t) => {
    const w = await world(t);
    const z = await up(w, w.hr, { name: 'HQ', lat: 1, lng: 1 });
    await rejectsWith(get(w, w.e1), 'forbidden');
    await rejectsWith(up(w, w.e1, { name: 'Mine', lat: 1, lng: 1 }), 'forbidden');
    await rejectsWith(up(w, w.e1, { id: z.id, name: 'Mine' }), 'forbidden');
    await rejectsWith(get(w, w.stranger), 'not_registered');
    await rejectsWith(up(w, w.off, { name: 'x', lat: 1, lng: 1 }), 'inactive');
    assert.equal((await w.db.sql(`select count(*)::int as n from public.zones`))[0].n, 1);
  });

  test('a supervisor cannot edit HR\'s zone or another supervisor\'s; nothing changes', async (t) => {
    const w = await world(t);
    const hrZone = await up(w, w.hr, { name: 'HQ', lat: 1, lng: 1 });
    const s2Zone = await up(w, w.sup2, { name: 'Other', lat: 2, lng: 2 });
    const before = await w.db.sql(`select * from public.zones order by id`);
    for (const z of [hrZone, s2Zone]) {
      await rejectsWith(up(w, w.sup, { id: z.id, name: 'Hijacked' }), 'forbidden');
      await rejectsWith(up(w, w.sup, { id: z.id, active: false }), 'forbidden');
    }
    assert.deepEqual(await w.db.sql(`select * from public.zones order by id`), before);
  });

  test('HR can edit any zone; a supervisor can edit their own', async (t) => {
    const w = await world(t);
    const mine = await up(w, w.sup, { name: 'Mine', lat: 1, lng: 1 });
    assert.equal((await up(w, w.hr, { id: mine.id, name: 'Renamed by HR' })).name, 'Renamed by HR');
    const back = await up(w, w.sup, { id: mine.id, name: 'Back', radius_m: 400, active: false });
    assert.deepEqual([back.name, back.radius_m, back.active, back.lat, back.scope], ['Back', 400, false, 1, 'team']);
  });

  test('the scope cannot be chosen or changed: only the role decides it', async (t) => {
    const w = await world(t);
    await rejectsWith(up(w, w.sup, { name: 'Wide', lat: 1, lng: 1, scope: 'everyone' }), 'forbidden');
    await rejectsWith(up(w, w.hr, { name: 'Narrow', lat: 1, lng: 1, scope: 'team' }), 'forbidden');
    const mine = await up(w, w.sup, { name: 'Mine', lat: 1, lng: 1, scope: 'team' });
    await rejectsWith(up(w, w.sup, { id: mine.id, scope: 'everyone' }), 'forbidden');
    assert.equal((await w.db.sql(`select scope from public.zones where id = $1`, [mine.id]))[0].scope, 'team');
  });

  test('a supervisor cannot make a zone look like someone else\'s', async (t) => {
    const w = await world(t);
    const z = await up(w, w.sup, { name: 'Mine', lat: 1, lng: 1, created_by: w.hr.id });
    assert.equal(z.created_by, w.sup.id);
  });

  test('invalid input: radius 99 and 2001, lat 91 and -91, lng 181, blank or long names, wrong types, missing fields, unknown id', async (t) => {
    const w = await world(t);
    const ok = { name: 'Fine', lat: 10, lng: 20, radius_m: 150 };
    const bad = [
      { ...ok, radius_m: 99 }, { ...ok, radius_m: 2001 }, { ...ok, lat: 91 }, { ...ok, lat: -91 }, { ...ok, lng: 181 }, { ...ok, lng: -181 },
      { ...ok, name: '' }, { ...ok, name: '   ' }, { ...ok, name: 'x'.repeat(61) }, { ...ok, name: null },
      { ...ok, lat: 'abc' }, { ...ok, lat: 'NaN' }, { ...ok, radius_m: 150.5 }, { ...ok, radius_m: 'big' }, { ...ok, active: 'maybe' },
      { name: 'No position' }, { lat: 10, lng: 20 },
    ];
    for (const p of bad) await rejectsWith(up(w, w.hr, p), 'invalid_input');
    await rejectsWith(up(w, w.hr, { id: 99999, name: 'Ghost' }), 'invalid_input');
    await rejectsWith(w.db.rpc(w.hr, 'upsert_zone', { p: [1, 2] }), 'invalid_input');
    assert.equal((await w.db.sql(`select count(*)::int as n from public.zones`))[0].n, 0);
    assert.deepEqual(await audit(w), []);
  });

  test('the edges are accepted: radius 100 and 2000, lat 90, lng -180, a 60 character name', async (t) => {
    const w = await world(t);
    await up(w, w.hr, { name: 'x'.repeat(60), lat: 90, lng: -180, radius_m: 100 });
    await up(w, w.hr, { name: 'Wide', lat: -90, lng: 180, radius_m: 2000 });
  });

  test('a bad edit changes nothing', async (t) => {
    const w = await world(t);
    const z = await up(w, w.hr, { name: 'HQ', lat: 1, lng: 1 });
    await rejectsWith(up(w, w.hr, { id: z.id, name: 'New name', radius_m: 5 }), 'invalid_input');
    assert.equal((await get(w, w.hr))[0].name, 'HQ');
  });

  test('audit: a create and an edit each write a zone_change row naming the zone and what changed; a no-op edit writes none', async (t) => {
    const w = await world(t);
    const z = await up(w, w.sup, { name: 'Branch', lat: 12.9, lng: 80.1 });
    await up(w, w.sup, { id: z.id, radius_m: 300, name: 'Branch' });
    await up(w, w.sup, { id: z.id, radius_m: 300 });
    const rows = await audit(w);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => [r.changed_by, r.employee_id]), [[w.sup.id, null], [w.sup.id, null]]);
    const [created, edited] = rows.map((r) => ({ old: r.old_value && JSON.parse(r.old_value), new: JSON.parse(r.new_value) }));
    assert.equal(created.old, null);
    assert.deepEqual([created.new.name, created.new.changed.radius_m, created.new.changed.lat], ['Branch', 150, 12.9]);
    assert.deepEqual([edited.new.name, edited.new.changed, edited.old], ['Branch', { radius_m: 300 }, { radius_m: 150 }]);
  });

  test('audit: HR sees zone changes in get_audit', async (t) => {
    const w = await world(t);
    await up(w, w.sup, { name: 'Branch', lat: 1, lng: 1 });
    const rows = await w.db.rpc(w.hr, 'get_audit', { p_from: await w.db.today(), p_to: await w.db.today() });
    assert.deepEqual(rows.map((r) => r.action), ['zone_change']);
  });

  test('get_zones: HR sees every zone, a supervisor sees everyone-zones and their own, with can_edit', async (t) => {
    const w = await world(t);
    const hq = await up(w, w.hr, { name: 'HQ', lat: 1, lng: 1 });
    const s1 = await up(w, w.sup, { name: 'S1', lat: 1, lng: 1 });
    const s2 = await up(w, w.sup2, { name: 'S2', lat: 1, lng: 1, active: false });
    const ids = (rows) => rows.map((r) => r.id);
    assert.deepEqual(ids(await get(w, w.hr)), [hq.id, s1.id, s2.id]);
    const mine = await get(w, w.sup);
    assert.deepEqual(ids(mine), [hq.id, s1.id]);
    assert.deepEqual(mine.map((r) => [r.can_edit, r.created_by_name]), [[false, 'Hana HR'], [true, 'Sam Supervisor']]);
    assert.deepEqual((await get(w, w.hr)).map((r) => r.can_edit), [true, true, true]);
    assert.deepEqual((await get(w, w.hr))[2].active, false);
    for (const r of await get(w, w.hr)) assert.deepEqual(Object.keys(r).sort(), zoneKeys);
  });

  test('get_zones uses the read budget (60 a minute), upsert_zone the write budget (30 a minute)', async (t) => {
    const w = await world(t);
    for (let i = 0; i < 60; i++) await get(w, w.hr);
    await rejectsWith(get(w, w.hr), 'rate_limited');
    for (let i = 0; i < 30; i++) await up(w, w.hr2, { name: `Z${i}`, lat: 1, lng: 1 });
    await rejectsWith(up(w, w.hr2, { name: 'one too many', lat: 1, lng: 1 }), 'rate_limited');
  });

  test('anon cannot call any of the new RPCs, and nobody reads the zones table directly', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    await denied(w.db.rpc('anon', 'get_zones'));
    await denied(w.db.rpc('anon', 'upsert_zone', { p: { name: 'x', lat: 1, lng: 1 } }));
    await denied(w.db.rpc('anon', 'ping_location', { p_lat: 1, p_lng: 1, p_accuracy: 1 }));
    await denied(w.db.rpc('anon', 'check_in', { p_lat: 1, p_lng: 1, p_accuracy: 1 }));
    for (const who of ['anon', w.e1, w.sup, w.hr]) {
      await denied(w.db.query(who, `select * from public.zones`));
      for (const sql of [`insert into public.zones (name, lat, lng, scope, created_by) values ('x', 1, 1, 'everyone', $1)`, `update public.zones set radius_m = 2000`, `delete from public.zones`]) {
        let touched = 0;
        try { touched = (await w.db.query(who, sql + ' returning id', sql.includes('$1') ? [w.hr.id] : [])).length; } catch (e) { assert.equal(e.code, '42501'); }
        assert.equal(touched, 0);
      }
    }
    assert.equal((await w.db.sql(`select count(*)::int as n, min(radius_m)::int as r from public.zones`))[0].r, 150);
  });

  test('the table itself refuses bad rows even from the SQL editor', async (t) => {
    const w = await world(t);
    const bad = [['x', 91, 0, 150, 'everyone'], ['x', 0, 181, 150, 'everyone'], ['x', 0, 0, 99, 'everyone'], ['x', 0, 0, 2001, 'everyone'],
                 ['', 0, 0, 150, 'everyone'], ['x'.repeat(61), 0, 0, 150, 'everyone'], [' x', 0, 0, 150, 'everyone'], ['x', 0, 0, 150, 'planet']];
    for (const [name, lat, lng, radius, scope] of bad) {
      await assert.rejects(w.db.sql(`insert into public.zones (name, lat, lng, radius_m, scope, created_by) values ($1,$2,$3,$4,$5,$6)`, [name, lat, lng, radius, scope, w.hr.id]), { code: '23514' }, JSON.stringify([name.length, lat, lng, radius, scope]));
    }
  });
});

describe('get_checkins after zones', { skip: SKIP }, () => {
  test('rows keep the step A shape plus auto_out; positions and zone timing stay out of it', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    const [r] = await w.db.rpc(w.e1, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31' });
    assert.deepEqual(Object.keys(r).sort(), ['att_date', 'auto_out', 'check_in', 'check_out', 'employee_id', 'lunch_end', 'lunch_start']);
  });

  test('an automatic check-out shows as auto_out = true, in the same rows a supervisor reads', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await ping(w, w.e1, AT('05:00'), here(north(HQ, 700)));
    await ping(w, w.e1, AT('05:02'), here(north(HQ, 700)));
    const [r] = await w.db.rpc(w.sup, 'get_checkins', { p_from: '2026-12-01', p_to: '2026-12-31', p_employee: w.e1.id });
    assert.deepEqual([r.auto_out, ms(r.check_out)], [true, ms(AT('04:00'))]);
  });
});

describe('no coordinates are kept anywhere', { skip: SKIP }, () => {
  test('after check-ins, pings, refusals and zone edits, no column of any table holds the positions that were sent', async (t) => {
    const w = await world(t);
    await office(w);
    // Odd, easy to recognise values that are not a zone centre: ~54 m from the office, and ~1.3 km away.
    const nearby = { lat: 13.0831234567, lng: 80.2709876543, acc: 33.3333 };
    const faraway = { lat: 13.0911111119, lng: 80.2811111119, acc: 47.7777 };
    await checkIn(w, w.e1, AT('04:00'), nearby);
    await ping(w, w.e1, AT('04:10'), nearby);
    await ping(w, w.e1, AT('04:20'), faraway);
    await ping(w, w.e1, AT('04:22'), faraway);                       // automatic check-out
    await rejectsWith(checkIn(w, w.e2, AT('04:00'), faraway), 'out_of_zone');
    await rejectsWith(checkIn(w, w.e4, AT('04:00'), { ...nearby, acc: 999 }), 'location_unclear');
    await checkIn(w, w.wfh, AT('04:00'), faraway);
    await w.db.rpc(w.sup, 'upsert_zone', { p: { name: 'Mine', lat: 13.01, lng: 80.02 } });

    const needles = ['13.0831234567', '80.2709876543', '13.0911111119', '80.2811111119', '33.3333', '47.7777', '13.08312', '80.27098', '13.09111', '80.28111'];
    const tables = await w.db.sql(`select n.nspname as s, c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                   where c.relkind = 'r' and n.nspname in ('public', 'private', 'auth')`);
    assert.ok(tables.some((x) => x.t === 'zones') && tables.some((x) => x.t === 'checkins') && tables.some((x) => x.t === 'rate_log'));
    for (const { s, t: tbl } of tables) {
      const dump = (await w.db.sql(`select x::text as r from ${s}.${tbl} x`)).map((r) => r.r).join('\n');
      for (const n of needles) assert.ok(!dump.includes(n), `${n} found in ${s}.${tbl}`);
    }
  });
});

describe('re-running schema.sql with zones in place', { skip: SKIP }, () => {
  test('a second run keeps zones, check-ins and audit rows, and leaves one check_in and the right constraints', async (t) => {
    const w = await world(t);
    const z = await office(w);
    await w.db.rpc(w.sup, 'upsert_zone', { p: { name: 'Mine', lat: 1, lng: 1 } });
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    await ping(w, w.e1, AT('04:30'), here(north(HQ, 700)));
    const snapshot = async () => ({
      zones: await w.db.sql(`select * from public.zones order by id`),
      checkins: await w.db.sql(`select * from public.checkins order by id`),
      audit: await w.db.sql(`select * from public.attendance_audit order by id`),
    });
    const before = await snapshot();
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    assert.deepEqual(await snapshot(), before);
    const [{ n }] = await w.db.sql(`select count(*)::int as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = 'check_in'`);
    assert.equal(n, 1);
    const def = (await w.db.sql(`select pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'public.attendance_audit'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%code_change%'`));
    assert.equal(def.length, 1);
    assert.match(def[0].d, /zone_change/);
    assert.equal((await checkIn(w, w.e2, AT('05:00'), here(HQ))).in_zone_id, Number(z.id)); // still works
  });

  test('a database from step A (checkins without the new columns, no zones) upgrades in place', async (t) => {
    const w = await world(t);
    await checkIn(w, w.e1, AT('04:00')); // a step A style row, no zones yet
    await w.db.exec(`alter table public.checkins drop column in_zone_id, drop column auto_out, drop column last_inside_at, drop column first_out_at;
                     drop function public.get_zones(); drop function public.upsert_zone(jsonb); drop function public.ping_location(float8, float8, float8);
                     drop function public.check_in(float8, float8, float8); drop table public.zones cascade;
                     create function public.check_in() returns jsonb language sql as $$ select '{}'::jsonb $$;
                     alter table public.attendance_audit drop constraint attendance_audit_action_check;
                     alter table public.attendance_audit add constraint attendance_audit_action_check check (action in ('insert','update','delete','role_change','team_change','profile_change','active_change','code_change','link'));`);
    await w.db.exec(readFileSync(SCHEMA_FILE, 'utf8'));
    const [row] = await checkins(w, w.e1);
    assert.deepEqual([row.auto_out, row.in_zone_id, row.last_inside_at, row.first_out_at], [false, null, null, null]);
    const names = (await w.db.sql(`select p.proname, pg_get_function_arguments(p.oid) as a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = 'check_in'`));
    assert.equal(names.length, 1, 'the old no-argument check_in() is gone');
    assert.ok(await checkIn(w, w.e2, AT('04:00')));
  });

  test('zones is in the backup role\'s read grant', async (t) => {
    const w = await world(t);
    const [r] = await w.db.sql(`select has_table_privilege('backup_reader', 'public.zones', 'select') as s, has_table_privilege('backup_reader', 'public.zones', 'insert') as i`);
    assert.deepEqual(r, { s: true, i: false });
  });
});

describe('review fixes: inside flag, auto check-out only after an in-zone check-in, zone edit rights', { skip: SKIP }, () => {
  const stored = async (w, emp) => (await w.db.sql(`select * from public.checkins where employee_id = $1`, [emp.id]))[0];
  const up = (w, who, p) => w.db.rpc(who, 'upsert_zone', { p });

  test('ping_location says inside = true only for THIS ping: inside, then outside, then a bad-state person', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.e1, AT('04:00'), here(HQ));
    assert.equal((await ping(w, w.e1, AT('04:10'), here(north(HQ, 10)))).inside, true);
    const out = await ping(w, w.e1, AT('04:20'), here(north(HQ, 700)));
    assert.equal(out.inside, false);
    assert.equal(out.zone_name, 'Head office', 'zone_name keeps showing the check-in zone');
    await checkIn(w, w.wfh, AT('04:00'), here(HQ));
    assert.equal((await ping(w, w.wfh, AT('04:10'), here(HQ))).inside, null, 'wfh_eligible: nothing is judged');
  });

  test('inside is null when the ping was not judged: no zone, a check-in made with no zone, lunch, after check-out', async (t) => {
    const w = await world(t);
    await checkIn(w, w.e1, AT('04:00'));
    assert.equal((await ping(w, w.e1, AT('04:05'), here(HQ))).inside, null, 'no zone applies');
    await office(w);
    assert.equal((await ping(w, w.e1, AT('04:10'), here(HQ))).inside, null, 'check-in was outside any zone');
    await checkIn(w, w.e2, AT('04:00'), here(HQ));
    await at(w, AT('05:00'), () => w.db.rpc(w.e2, 'start_lunch'));
    assert.equal((await ping(w, w.e2, AT('05:05'), here(HQ))).inside, null, 'lunch');
    await at(w, AT('05:30'), () => w.db.rpc(w.e2, 'end_lunch'));
    assert.equal((await ping(w, w.e2, AT('05:35'), here(north(HQ, 700)))).inside, false);
    await at(w, AT('06:00'), () => w.db.rpc(w.e2, 'check_out'));
    assert.equal((await ping(w, w.e2, AT('06:05'), here(HQ))).inside, null, 'after check-out');
  });

  test('checked in while no zone applied; HR adds a zone; being outside never checks them out', async (t) => {
    const w = await world(t);
    await checkIn(w, w.e1, AT('04:00'));
    await office(w);
    for (const hm of ['05:00', '05:01', '05:05', '06:00']) await ping(w, w.e1, AT(hm), here(north(HQ, 700)));
    const r = await stored(w, w.e1);
    assert.deepEqual([r.check_out, r.auto_out, r.in_zone_id], [null, false, null]);
  });

  test('a WFH check-in, then wfh_eligible is turned off: outside pings never check them out', async (t) => {
    const w = await world(t);
    await office(w);
    await checkIn(w, w.wfh, AT('04:00'), here(north(HQ, 5000)));
    await w.db.sql(`update public.profiles set wfh_eligible = false where id = $1`, [w.wfh.id]);
    for (const hm of ['05:00', '05:01', '05:05']) await ping(w, w.wfh, AT(hm), here(north(HQ, 5000)));
    const r = await stored(w, w.wfh);
    assert.deepEqual([r.check_out, r.auto_out, r.in_zone_id], [null, false, null]);
  });

  test('an HR person makes an everyone-zone and is made a supervisor: they cannot edit or switch it off, can_edit is false', async (t) => {
    const w = await world(t);
    const z = await up(w, w.hr2, { name: 'HQ', lat: 1, lng: 1 });
    assert.equal(z.scope, 'everyone');
    await w.db.rpc(w.hr, 'set_role', { p_profile: w.hr2.id, p_role: 'supervisor' });
    await rejectsWith(up(w, w.hr2, { id: z.id, name: 'Mine now' }), 'forbidden');
    await rejectsWith(up(w, w.hr2, { id: z.id, active: false }), 'forbidden');
    assert.deepEqual((await w.db.sql(`select name, active from public.zones where id = $1`, [z.id]))[0], { name: 'HQ', active: true });
    assert.equal((await w.db.rpc(w.hr2, 'get_zones')).find((r) => r.id === z.id).can_edit, false);
  });

  test('a supervisor still edits their own team zone, and can_edit is true for it', async (t) => {
    const w = await world(t);
    const z = await up(w, w.sup, { name: 'Mine', lat: 1, lng: 1 });
    assert.equal(z.can_edit, true);
    assert.equal((await up(w, w.sup, { id: z.id, name: 'Mine 2' })).name, 'Mine 2');
  });

  test('a deactivated supervisor\'s team zone stops applying to the team', async (t) => {
    const w = await world(t);
    await teamZone(w, w.sup);
    const n = async () => (await w.db.sql(`select count(*)::int as n from private.zones_for($1)`, [w.e1.id]))[0].n;
    assert.equal(await n(), 1);
    await w.db.sql(`update public.profiles set active = false where id = $1`, [w.sup.id]);
    assert.equal(await n(), 0);
  });

  test('position_ok refuses latitude and longitude beyond the globe on both sides, and accepts the edges', async (t) => {
    const w = await world(t);
    const ok = async (lat, lng) => (await w.db.sql(`select private.position_ok($1::float8, $2::float8, 10::float8) as ok`, [lat, lng]))[0].ok;
    for (const [lat, lng] of [[-91, 0], [91, 0], [0, -181], [0, 181]]) assert.equal(await ok(lat, lng), false, `${lat},${lng}`);
    for (const [lat, lng] of [[-90, 0], [90, 0], [0, -180], [0, 180]]) assert.equal(await ok(lat, lng), true, `${lat},${lng}`);
  });
});
