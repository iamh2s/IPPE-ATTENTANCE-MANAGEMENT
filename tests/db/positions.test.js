// Spec N (docs/specs/N-maps-and-positions.md): the position at the day's first check-in, HR's only, erased after 90 days.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, rejectsWith, denied, SKIP, HQ, north, addDays, SCHEMA_FILE } from './harness.js';

const D = '2026-12-16'; // a Wednesday
const T = (hhmm, day = D) => new Date(`${day}T${hhmm}:00+05:30`).toISOString(); // India time -> instant
const at = (w, hhmm, fn, day = D) => w.db.withClock(T(hhmm, day), fn);
const pos = (p, acc = 20) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: acc });
const on = (w, who, hhmm, args = {}) => at(w, hhmm, () => w.db.rpc(who, 'check_in', args));
const KEYS = ['in_lat', 'in_lng', 'in_accuracy_m'];
const saved = async (w, who, day = D) => (await w.db.sql(`select in_lat, in_lng, in_accuracy_m from public.checkins where employee_id = $1 and att_date = $2`, [who.id, day]))[0];
const none = { in_lat: null, in_lng: null, in_accuracy_m: null };
const at_ = (p, acc = 20) => ({ in_lat: p.lat, in_lng: p.lng, in_accuracy_m: acc });
const noKeys = (j, what) => assert.ok(!/"in_(lat|lng|accuracy_m)"/.test(JSON.stringify(j)), `${what}: ${JSON.stringify(j)}`);

describe('N4: the day\'s first check-in saves a usable position', { skip: SKIP }, () => {
  test('saved on the first ON only; ON again, check_out and ping_location store nothing new', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '09:00', pos(HQ, 20));
    assert.deepEqual(await saved(w, w.e1), at_(HQ, 20));
    await at(w, '10:00', () => w.db.rpc(w.e1, 'ping_location', pos(north(HQ, 50), 30)));
    await at(w, '12:00', () => w.db.rpc(w.e1, 'check_out', pos(north(HQ, 60), 10)));
    await on(w, w.e1, '12:30', pos(north(HQ, 40), 5));
    await at(w, '13:00', () => w.db.rpc(w.e1, 'ping_location', pos(north(HQ, 30), 8)));
    assert.deepEqual(await saved(w, w.e1), at_(HQ, 20), 'still the first ON\'s position');
  });

  test('missing, partial, off the globe or less clear than private.max_accuracy(): all three stay null, and check-in works as before', async (t) => {
    const w = await world(t);  // no zone: nothing refuses these
    const cases = [[w.e1, {}], [w.e2, { p_lat: HQ.lat, p_lng: HQ.lng }], [w.e4, { p_lat: HQ.lat, p_lng: null, p_accuracy: 10 }],
      [w.free, { p_lat: 95, p_lng: HQ.lng, p_accuracy: 10 }], [w.sup, { p_lat: HQ.lat, p_lng: 181, p_accuracy: 10 }],
      [w.sup2, pos(HQ, 150.5)], [w.hr2, pos(HQ, -1)]];
    for (const [who, args] of cases) {
      await on(w, who, '09:00', args);
      assert.deepEqual(await saved(w, who), none, `${who.email}: ${JSON.stringify(args)}`);
    }
    assert.equal((await w.db.sql(`select count(*)::int as n from public.attendance where att_date = $1 and status = 'P'`, [D]))[0].n, cases.length);
    await on(w, w.hr, '09:00', pos(HQ, 150));
    assert.deepEqual(await saved(w, w.hr), at_(HQ, 150), 'exactly private.max_accuracy() is usable');
  });
});

describe('N5: every role, and WFH, OD and permission check-ins', { skip: SKIP }, () => {
  test('a WFH check-in records home; OD and permission check-ins outside the zones, HR and a supervisor: all saved', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    const home = north(HQ, 5000), site = north(HQ, 8000), bank = north(HQ, 3000);
    await w.db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, status, requested_by, decided_by, decided_at)
                    values ($1, $2, 'Site B', 'Client visit', 'approved', $3, $3, now())`, [w.e1.id, D, w.sup.id]);
    await w.db.sql(`insert into public.permission_requests (employee_id, att_date, from_min, to_min, reason, status, decided_by, decided_at)
                    values ($1, $2, 540, 600, 'Bank', 'approved', $3, now())`, [w.e2.id, D, w.hr.id]);
    assert.equal((await on(w, w.wfh, '09:00', pos(home, 25))).check_out, null);
    assert.deepEqual((await w.db.attendanceOf(w.wfh)).map((a) => a.status), ['WFH']);
    await on(w, w.e1, '09:05', pos(site, 12));
    await on(w, w.e2, '09:10', pos(bank, 18));
    await on(w, w.hr, '09:15', pos(HQ, 7));
    await on(w, w.sup, '09:20', pos(north(HQ, 30), 9));
    assert.deepEqual(await saved(w, w.wfh), at_(home, 25));
    assert.deepEqual(await saved(w, w.e1), at_(site, 12));
    assert.deepEqual(await saved(w, w.e2), at_(bank, 18));
    assert.deepEqual(await saved(w, w.hr), at_(HQ, 7));
    assert.deepEqual(await saved(w, w.sup), at_(north(HQ, 30), 9));
  });
});

describe('N6: only HR reads positions', { skip: SKIP }, () => {
  const P = north(HQ, 30);  // e1's spot: not the zone's centre, so its numbers appear nowhere else
  async function day(t) {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    const mine = await on(w, w.e1, '09:00', pos(P, 20));
    const hrs = await on(w, w.hr2, '09:05', pos(north(HQ, 10), 15));
    await w.db.sql(`insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note) values ($1, $2, 1110, 1200, 'Slab pour')`, [w.e1.id, D]);
    await w.db.sql(`insert into public.holiday_work_requests (employee_id, att_date) values ($1, $2)`, [w.e1.id, D]);
    return { w, mine, hrs };
  }
  const reads = (w, who) => at(w, '11:00', async () => ({
    get_checkins: (await w.db.rpc(who, 'get_checkins', { p_from: D, p_to: D })).find((c) => c.employee_id === w.e1.id),
    get_history: (await w.db.rpc(who, 'get_history', { p_from: D, p_to: D, p_person: w.e1.id })).days[0],
    get_overtime: (await w.db.rpc(who, 'get_overtime', { p_status: 'all' })).find((r) => r.employee_id === w.e1.id),
    get_holiday_work_requests: (await w.db.rpc(who, 'get_holiday_work_requests', { p_status: 'all' })).find((r) => r.employee_id === w.e1.id),
  }));

  test('HR, the owner and another HR, get in_lat, in_lng and in_accuracy_m on every item with check-in times', async (t) => {
    const { w, hrs } = await day(t);
    for (const who of [w.hr, w.hr2]) {
      for (const [rpc, item] of Object.entries(await reads(w, who))) {
        assert.ok(item, `${rpc}: e1's item`);
        assert.deepEqual(Object.fromEntries(KEYS.map((k) => [k, item[k]])), at_(P, 20), `${who.email} ${rpc}`);
      }
    }
    assert.deepEqual(Object.fromEntries(KEYS.map((k) => [k, hrs[k]])), at_(north(HQ, 10), 15), 'HR\'s own check_in reply');
    const other = (await at(w, '11:00', () => w.db.rpc(w.hr, 'get_checkins', { p_from: D, p_to: D }))).find((c) => c.employee_id === w.hr2.id);
    assert.equal(other.in_accuracy_m, 15);
  });

  test('an employee gets none of the three keys, not even for their own check-in; anon gets nothing (a supervisor: O7 below)', async (t) => {
    const { w, mine } = await day(t);
    noKeys(mine, 'e1\'s check_in reply');
    noKeys(await at(w, '10:00', () => w.db.rpc(w.e1, 'ping_location', pos(HQ, 20))), 'e1\'s ping reply');
    noKeys(await at(w, '10:30', () => w.db.rpc(w.e1, 'check_out', pos(HQ, 20))), 'e1\'s check_out reply');
    for (const [rpc, item] of Object.entries(await reads(w, w.e1))) {
      assert.ok(item, `e1 sees their own item in ${rpc}`);
      noKeys(item, `e1 ${rpc}`);
    }
    noKeys(await at(w, '11:00', () => w.db.rpc(w.e1, 'get_checkins', { p_from: D, p_to: D })), 'e1 get_checkins');
    noKeys(await at(w, '11:00', () => w.db.rpc(w.e1, 'get_corrections', { p_status: 'all' })), 'e1 get_corrections');
    await denied(w.db.rpc('anon', 'get_checkins', { p_from: D, p_to: D }));
    await denied(w.db.query('anon', 'select in_lat from public.checkins'));
    await denied(w.db.query(w.e1, 'select in_lat from public.checkins'));
  });

  test('positions are copied nowhere: no other column of any table (audit log, corrections, rate log...), nor export_all', async (t) => {
    const { w } = await day(t);
    const lat = String(P.lat);
    await at(w, '10:00', () => w.db.rpc(w.e1, 'request_correction', { p: { att_date: D, field: 'check_out', time: '09:45', reason: 'Left early' } }));
    const tables = await w.db.sql(`select n.nspname as s, c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                   where c.relkind = 'r' and n.nspname in ('public', 'private', 'auth')`);
    assert.ok(['attendance_audit', 'correction_requests', 'rate_log', 'overtime_requests'].every((n) => tables.some((x) => x.t === n)));
    for (const { s, t: tbl } of tables) {
      const [r] = await w.db.sql(`select count(*)::int as n from ${s}.${tbl} x where (to_jsonb(x) - private.position_keys())::text like '%' || $1 || '%'`, [lat]);
      assert.equal(r.n, 0, `${s}.${tbl}`);
    }
    assert.equal((await w.db.sql(`select count(*)::int as n from public.checkins where in_lat = $1`, [P.lat]))[0].n, 1, 'only e1\'s first check-in holds it');
    const all = await at(w, '11:00', () => w.db.rpc(w.hr, 'export_all', {}));
    noKeys(all, 'export_all');
    assert.ok(!JSON.stringify(all).includes(lat), 'export_all carries no position');
  });
});

describe('O7: a supervisor reads the positions of their own team, never their own or another team\'s', { skip: SKIP }, () => {
  const P = north(HQ, 30), Q = north(HQ, 40), S = north(HQ, 50);  // e1 (Sam's team), e4 (Sia's team), Sam himself
  async function day(t) {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '09:00', pos(P, 20));
    await on(w, w.e4, '09:02', pos(Q, 21));
    const own = await on(w, w.sup, '09:04', pos(S, 22));
    await w.db.sql(`update public.profiles set worker_type = 'labour' where id in ($1, $2)`, [w.e1.id, w.e4.id]);
    for (const who of [w.e1, w.e4, w.sup]) {
      await w.db.sql(`insert into public.overtime_requests (employee_id, att_date, from_min, to_min, note) values ($1, $2, 1110, 1200, 'Slab pour')`, [who.id, D]);
    }
    return { w, own };
  }
  const keys = (item) => Object.fromEntries(KEYS.filter((k) => k in item).map((k) => [k, item[k]]));
  const items = (w, who, person) => at(w, '11:00', async () => ({
    get_checkins: (await w.db.rpc(who, 'get_checkins', { p_from: D, p_to: D })).find((c) => c.employee_id === person.id),
    get_history: (await w.db.rpc(who, 'get_history', { p_from: D, p_to: D, p_person: person.id })).days[0],
    get_overtime: (await w.db.rpc(who, 'get_overtime', { p_status: 'all' })).find((r) => r.employee_id === person.id),
  }));

  test('Sam reads e1\'s on every item with check-in times; Sia reads e4\'s; HR reads all three', async (t) => {
    const { w } = await day(t);
    for (const [who, person, p, acc] of [[w.sup, w.e1, P, 20], [w.sup2, w.e4, Q, 21], [w.hr, w.e1, P, 20], [w.hr, w.e4, Q, 21], [w.hr, w.sup, S, 22]]) {
      for (const [rpc, item] of Object.entries(await items(w, who, person))) {
        assert.ok(item, `${who.email} sees ${person.email} in ${rpc}`);
        assert.deepEqual(keys(item), at_(p, acc), `${who.email} reads ${person.email} in ${rpc}`);
      }
    }
  });

  test('never a supervisor\'s own, never another team\'s; an employee none', async (t) => {
    const { w, own } = await day(t);
    noKeys(own, 'Sam\'s own check_in reply');
    noKeys(await at(w, '10:00', () => w.db.rpc(w.sup, 'ping_location', pos(S, 22))), 'Sam\'s own ping reply');
    for (const [rpc, item] of Object.entries(await items(w, w.sup, w.sup))) {
      assert.ok(item, `Sam sees himself in ${rpc}`);
      noKeys(item, `Sam's own item in ${rpc}`);
    }
    for (const [who, mate] of [[w.sup, w.e4], [w.sup2, w.e1], [w.sup2, w.sup]]) {
      const all = await at(w, '11:00', async () => [await w.db.rpc(who, 'get_checkins', { p_from: D, p_to: D }), await w.db.rpc(who, 'get_overtime', { p_status: 'all' })]);
      assert.ok(!JSON.stringify(all).includes(mate.id), `${who.email} sees nothing of ${mate.email}`);
    }
    // Moved to Sia's team: Sam no longer reads e1's position, Sia does.
    await w.db.sql('update public.profiles set supervisor_id = $1 where id = $2', [w.sup2.id, w.e1.id]);
    assert.ok(!JSON.stringify(await items(w, w.sup, w.e1).catch(() => ({}))).match(/"in_lat"/), 'Sam after the move');
    assert.deepEqual(keys((await items(w, w.sup2, w.e1)).get_checkins), at_(P, 20), 'Sia after the move');
    for (const [rpc, item] of Object.entries(await items(w, w.e4, w.e4))) noKeys(item, `e4's own ${rpc}`);
  });
});

describe('N8: positions are erased 90 days after their day', { skip: SKIP }, () => {
  test('the nightly job nulls them once the day is more than 90 days old (India date); the times stay', async (t) => {
    const w = await world(t);
    const night = '2026-12-22T18:35:00Z';  // 00:05 India on 23 Dec, when night-close runs
    const today = '2026-12-23';
    const people = { 89: w.e1, 90: w.e2, 91: w.e4, 200: w.free };
    for (const [age, who] of Object.entries(people)) {
      const day = addDays(today, -Number(age));
      await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, check_out, in_lat, in_lng, in_accuracy_m)
                      values ($1, $2::date, $2::date + time '04:00', $2::date + time '12:30', $3, $4, 20)`, [who.id, day, HQ.lat, HQ.lng]);
    }
    const before = await w.db.sql(`select employee_id, check_in, check_out from public.checkins order by employee_id`);
    for (let run = 1; run <= 2; run++) {
      await w.db.withClock(night, () => w.db.sql('select private.night_close()'));
      for (const [age, who] of Object.entries(people)) {
        assert.deepEqual(await saved(w, who, addDays(today, -Number(age))), Number(age) > 90 ? none : at_(HQ, 20), `${age} days old, run ${run}`);
      }
    }
    assert.deepEqual(await w.db.sql(`select employee_id, check_in, check_out from public.checkins order by employee_id`), before, 'the times stay');
  });
});

describe('the columns', { skip: SKIP }, () => {
  test('ping_location stores nothing: the three in_ columns are the table\'s only position columns', async (t) => {
    const w = await world(t);
    const cols = await w.db.sql(`select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = 'checkins'
                                  and column_name ~ '(lat|lng|lon|accura|pos)' order by 1`);
    assert.deepEqual(cols.map((c) => c.column_name), ['in_accuracy_m', 'in_lat', 'in_lng']);
    await on(w, w.e1, '09:00');  // no zone yet, so no position is needed; then the pings are judged against one
    await w.db.addZone({ by: w.hr });
    await at(w, '10:00', () => w.db.rpc(w.e1, 'ping_location', pos(HQ, 20)));
    await at(w, '10:01', () => w.db.rpc(w.e1, 'ping_location', pos(north(HQ, 2000), 20)));
    assert.deepEqual(await saved(w, w.e1), none, 'a ping never fills them');
  });

  test('checks: on the globe, accuracy >= 0, all three or none; schema.sql applies twice and keeps the positions', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.hr });
    await on(w, w.e1, '09:00', pos(HQ, 20));
    const schema = readFileSync(SCHEMA_FILE, 'utf8');
    await w.db.exec(schema);
    await w.db.exec(schema);
    assert.deepEqual(await saved(w, w.e1), at_(HQ, 20));
    const bad = [[91, 0, 1], [-91, 0, 1], [0, 181, 1], [0, -181, 1], [0, 0, -1], [0, 0, null], [null, 0, 1], [0, null, null], ['NaN', 0, 1]];
    for (const [lat, lng, acc] of bad) {
      await assert.rejects(w.db.sql(`update public.checkins set in_lat = $1, in_lng = $2, in_accuracy_m = $3 where employee_id = $4`, [lat, lng, acc, w.e1.id]),
        /check constraint/, JSON.stringify([lat, lng, acc]));
    }
    assert.deepEqual(await saved(w, w.e1), at_(HQ, 20));
    await rejectsWith(on(w, w.e1, '09:30', pos(HQ, 20)), 'already_checked_in');
  });
});
