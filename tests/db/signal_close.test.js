// Spec S5 (B4): ping_location stamps checkins.last_ping_at for any call with a position, a rough one too (a sign of life), and
// answers a rough or missing reading with unclear: true in place of location_unclear. A rough reading counts only as outside,
// and only when outside by more than its error. private.signal_close() (pg_cron, every 5 minutes) ends a day ON from the
// app after private.signal_mins() minutes without a reading, at the last time seen inside a zone.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, HQ, north } from './harness.js';

const D = '2026-12-16';  // a Wednesday
const T = (hm, day = D) => new Date(`${day}T${hm.length === 5 ? hm + ':00' : hm}+05:30`).toISOString();
const rpc = (w, who, name, args, hm) => w.db.withClock(T(hm), () => w.db.rpc(who, name, args));
const at = (p, accuracy = 20) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: accuracy });
const FAR = north(HQ, 5000);
const iso = (x) => (x == null ? null : new Date(x).toISOString());
const row = async (w, who) => (await w.db.sql('select * from public.checkins where employee_id = $1', [who.id]))[0];
const sweep = async (w, hm, day = D) => (await w.db.withClock(T(hm, day), () => w.db.sql('select private.signal_close() as n')))[0].n;
const office = (w) => w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });  // radius 150
const appIn = (w, who, hm = '09:00', p = HQ) => rpc(w, who, 'check_in', { ...at(p), p_app: true }, hm);
const outMin = async (w) => Math.ceil((await w.db.sql('select private.out_secs() as s'))[0].s / 60);
const plus = (hm, min) => { const [h, m] = hm.split(':').map(Number); const t = h * 60 + m + min; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

describe('S5: readings while checked in, and the 30-minute close', { skip: SKIP }, () => {
  test('the constant is 30 minutes', async (t) => {
    const w = await world(t);
    assert.deepEqual(await w.db.sql('select private.signal_mins() as m'), [{ m: 30 }]);
  });

  test('every reading with a position stamps last_ping_at; a good one answers unclear: false, a rough one unclear: true and no error', async (t) => {
    const w = await world(t);
    await office(w);
    await appIn(w, w.e1);
    const good = await rpc(w, w.e1, 'ping_location', at(HQ), '09:05');
    assert.deepEqual([good.unclear, good.inside, iso((await row(w, w.e1)).last_ping_at)], [false, true, T('09:05')]);
    for (const [hm, p] of [['09:06', at(HQ, 400)], ['09:07', at(HQ, null)], ['09:08', at(HQ, -1)]]) {
      const r = await rpc(w, w.e1, 'ping_location', p, hm);
      assert.deepEqual([r.unclear, r.inside, r.check_out], [true, null, null], hm);
      assert.equal(iso((await row(w, w.e1)).last_ping_at), T(hm), `${hm}: a rough reading is a sign of life`);
    }
  });

  test('a call with no position stamps nothing and answers unclear: true', async (t) => {
    const w = await world(t);
    await office(w);
    await appIn(w, w.e1);
    for (const p of [{}, { p_lat: HQ.lat }, { p_lng: HQ.lng, p_accuracy: 10 }, { p_lat: 91, p_lng: HQ.lng, p_accuracy: 10 }]) {
      const r = await rpc(w, w.e1, 'ping_location', p, '09:10');
      assert.equal(r.unclear, true, JSON.stringify(p));
    }
    assert.equal((await row(w, w.e1)).last_ping_at, null);
    await rejectsWith(rpc(w, w.e2, 'ping_location', {}, '09:10'), 'not_checked_in');
  });

  test('a rough reading outside by more than its error counts toward the check-out; inside its error it changes nothing', async (t) => {
    const w = await world(t);
    await office(w);
    const m = await outMin(w);
    await appIn(w, w.e1);
    const near = await rpc(w, w.e1, 'ping_location', at(north(HQ, 400), 300), '09:10');  // 400 m <= 150 + 300
    assert.deepEqual([near.inside, near.first_out_at], [null, null]);
    const a = await rpc(w, w.e1, 'ping_location', at(FAR, 300), '09:20');  // 5 km > 150 + 300
    assert.deepEqual([a.unclear, a.inside, iso(a.first_out_at), a.check_out], [true, false, T('09:20'), null]);
    const b = await rpc(w, w.e1, 'ping_location', at(FAR, 300), plus('09:20', m));
    assert.deepEqual([iso(b.check_out), b.auto_out], [T('09:00'), true], 'stamped at the last time inside (the check-in)');
  });

  test('a rough reading never counts as inside: it neither sets last_inside_at nor clears an outside reading; nor does a missing accuracy count as outside', async (t) => {
    const w = await world(t);
    await office(w);
    const m = await outMin(w);
    await appIn(w, w.e1);
    await rpc(w, w.e1, 'ping_location', at(FAR, null), '09:05');
    assert.equal((await row(w, w.e1)).first_out_at, null, 'no accuracy: not outside');
    await rpc(w, w.e1, 'ping_location', at(FAR), '09:10');
    const r = await rpc(w, w.e1, 'ping_location', at(HQ, 400), '09:10:30');
    assert.deepEqual([iso(r.first_out_at), iso((await row(w, w.e1)).last_inside_at)], [T('09:10'), T('09:00')]);
    assert.equal(iso((await rpc(w, w.e1, 'ping_location', at(FAR), plus('09:10', m))).check_out), T('09:00'));
  });

  test('signal_close ends an app day after 30 minutes with no reading, at the last time seen inside, auto_out; a reading keeps it away', async (t) => {
    const w = await world(t);
    await office(w);
    await appIn(w, w.e1, '09:00');
    await appIn(w, w.e2, '09:00');
    await rpc(w, w.e2, 'ping_location', at(HQ), '09:10');
    await rpc(w, w.e2, 'ping_location', at(north(HQ, 400), 400), '09:20');  // rough, within its error: a sign of life only
    assert.equal(await sweep(w, '09:29:59'), 0);
    assert.equal(await sweep(w, '09:30'), 1);
    assert.deepEqual([iso((await row(w, w.e1)).check_out), (await row(w, w.e1)).auto_out], [T('09:00'), true]);
    assert.equal((await row(w, w.e2)).check_out, null);
    assert.equal(await sweep(w, '09:49'), 0);
    assert.equal(await sweep(w, '09:50'), 1);
    assert.deepEqual([iso((await row(w, w.e2)).check_out), (await row(w, w.e2)).auto_out], [T('09:10'), true], 'the last time inside, not the last reading');
    assert.equal((await rpc(w, w.e1, 'check_in', { ...at(HQ), p_app: true }, '10:00')).check_out, null, 'readings back: ON again');
    assert.equal((await row(w, w.e1)).away_secs, 3600, 'the gap is not work');
  });

  test('signal_close never closes a website check-in, nor WFH people, people with no zones or people ticked for the website', async (t) => {
    const w = await world(t);
    await w.db.addZone({ by: w.sup, name: 'Team yard', ...HQ, scope: 'team' });  // only the supervisor's team has a zone
    await w.db.sql('update public.profiles set web_checkin = true where id = $1', [w.e2.id]);
    await rpc(w, w.e1, 'check_in', at(HQ), '09:00');  // the website
    await appIn(w, w.wfh);
    await appIn(w, w.e2);  // ticked, in the app
    await appIn(w, w.free);  // no zone applies
    assert.deepEqual((await w.db.sql('select by_app from public.checkins order by id')).map((x) => x.by_app), [false, true, true, true]);
    assert.equal(await sweep(w, '17:00'), 0);
    assert.deepEqual((await w.db.sql('select check_out from public.checkins')).map((x) => x.check_out), [null, null, null, null]);
    await appIn(w, w.e4, '17:00');  // no zone applies to e4 either (Team yard is for sup's team)
    assert.equal(await sweep(w, '17:40'), 0);
  });

  test('not inside an OD or permission window; after an OD window the stamp is never before its end', async (t) => {
    const w = await world(t);
    await office(w);
    await w.db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, status, requested_by, decided_by, decided_at, from_min, to_min)
      values ($1, $2, 'Site B', 'Pour', 'approved', $1, $3, now(), 540, 720)`, [w.e1.id, D, w.hr.id]);  // 09:00 to 12:00
    await w.db.sql(`insert into public.permission_requests (employee_id, att_date, from_min, to_min, reason, status, decided_by, decided_at)
      values ($1, $2, 600, 690, 'Bank', 'approved', $3, now())`, [w.e2.id, D, w.hr.id]);  // 10:00 to 11:30
    await appIn(w, w.e1, '09:00', FAR);
    await appIn(w, w.e2, '09:00');
    await rpc(w, w.e2, 'ping_location', at(HQ), '09:45');
    assert.equal(await sweep(w, '11:00'), 0, 'both inside their windows');
    assert.equal(await sweep(w, '11:31'), 1);
    assert.equal(iso((await row(w, w.e2)).check_out), T('09:45'));
    assert.equal(await sweep(w, '12:01'), 1);
    assert.equal(iso((await row(w, w.e1)).check_out), T('12:00'), 'the OD end');
  });

  test('only today\'s rows that are ON: an OFF row and yesterday\'s row are left to check_out and night_close', async (t) => {
    const w = await world(t);
    await office(w);
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, on_at, by_app) values ($1, '2026-12-15', $2, $2, true)`, [w.e1.id, T('09:00', '2026-12-15')]);
    await appIn(w, w.e2, '09:00');
    await rpc(w, w.e2, 'check_out', at(HQ), '09:10');
    assert.equal(await sweep(w, '12:00'), 0);
    assert.equal((await row(w, w.e1)).check_out, null);
    assert.equal(iso((await row(w, w.e2)).check_out), T('09:10'));
  });
});
