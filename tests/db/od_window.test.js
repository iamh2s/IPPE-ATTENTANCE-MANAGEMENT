// Spec R2: an OD has a time window (od_requests.from_min, to_min) and only HR decides it. Inside the window check-in works
// anywhere and nobody is checked out; after it, a person outside every zone is (ping_location, the 18:30 job, night_close).
// Requests made before spec R have no times and cover the whole day, as before.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, HQ, north } from './harness.js';

const D = '2026-12-16';  // a Wednesday
const T = (hm, day = D) => new Date(`${day}T${hm.length === 5 ? hm + ':00' : hm}+05:30`).toISOString();  // India time
const rpc = (w, who, name, args, hm = '09:00', day = D) => w.db.withClock(T(hm, day), () => w.db.rpc(who, name, args));
const SITE = north(HQ, 5000);
const pos = (p) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: 20 });
const ask = (w, who, p, hm = '09:00') => rpc(w, who, 'request_od', { p: { att_date: D, place: 'Site B', reason: 'Pour', from: '11:00', to: '15:00', ...p } }, hm);
const iso = (x) => (x == null ? null : new Date(x).toISOString());
const row = async (w, who) => (await w.db.sql('select * from public.checkins where employee_id = $1', [who.id]))[0];
/** An approved OD for `who` on D, straight into the table (from/to null: a request made before spec R). */
const approved = (w, who, from = 660, to = 900, day = D) => w.db.sql(`insert into public.od_requests
    (employee_id, att_date, place, reason, status, requested_by, decided_by, decided_at, from_min, to_min)
  values ($1, $2, 'Site B', 'Pour', 'approved', $1, $3, now(), $4, $5)`, [who.id, day, who.id === w.hr.id ? w.hr2.id : w.hr.id, from, to]);
const office = (w) => w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });

describe('R2: OD with a time window, approved only by HR', { skip: SKIP }, () => {
  test('request_od takes from and to (HH:MM), to after from and no later than 18:30; the reply and the lists carry them', async (t) => {
    const w = await world(t);
    for (const bad of [{ from: undefined }, { to: undefined }, { from: '9:00' }, { to: '15:00:00' }, { from: '24:00' }, { to: '15:60' },
      { from: '15:00', to: '15:00' }, { from: '15:00', to: '11:00' }, { to: '18:31' }, { from: 11, to: 15 }, { from: null }]) {
      await rejectsWith(ask(w, w.e1, bad), 'invalid_input', JSON.stringify(bad));
    }
    const r = await ask(w, w.e1, { from: '00:00', to: '18:30' });
    assert.deepEqual([r.from, r.to, r.status], ['00:00', '18:30', 'pending']);
    const s = await ask(w, w.sup, { employee_id: w.e2.id, from: '10:05', to: '12:45' });
    assert.deepEqual([s.employee_id, s.from, s.to], [w.e2.id, '10:05', '12:45'], 'a supervisor still asks for a team member');
    const rows = await w.db.sql('select from_min, to_min from public.od_requests order by id');
    assert.deepEqual(rows.map((x) => [x.from_min, x.to_min]), [[0, 1110], [605, 765]]);
    assert.deepEqual((await rpc(w, w.hr, 'get_od_requests', { p_status: 'all' })).map((x) => [x.from, x.to]), [['10:05', '12:45'], ['00:00', '18:30']]);
    await approved(w, w.e4, null, null);
    const old = (await rpc(w, w.hr, 'get_od_requests', { p_status: 'approved' }))[0];
    assert.deepEqual([old.from, old.to], [null, null], 'a request from before spec R');
  });

  test('the table keeps a window whole and inside the day: both null, or 0 <= from < to <= 18:30', async (t) => {
    const w = await world(t);
    for (const [from, to] of [[660, null], [null, 900], [900, 900], [900, 660], [-1, 60], [600, 1111]]) {
      await assert.rejects(approved(w, w.e1, from, to), { code: '23514' }, `${from}-${to}`);
    }
  });

  test('decide_od: only HR, never for themselves; a supervisor, an employee or HR for themselves get forbidden', async (t) => {
    const w = await world(t);
    const mine = await ask(w, w.e1, {});
    const team = await ask(w, w.sup, { employee_id: w.e2.id });
    const hrs = await ask(w, w.hr, {});
    for (const [who, r] of [[w.sup, mine], [w.sup, team], [w.e1, mine], [w.e2, mine], [w.hr, hrs]]) {
      for (const approve of [true, false]) await rejectsWith(rpc(w, who, 'decide_od', { p_id: r.id, p_approve: approve }), 'forbidden');
    }
    assert.deepEqual((await w.db.sql('select status from public.od_requests order by id')).map((x) => x.status), ['pending', 'pending', 'pending']);
    const can = async (who) => Object.fromEntries((await rpc(w, who, 'get_od_requests', {})).map((x) => [x.id, x.can_decide]));
    assert.deepEqual(await can(w.hr), { [mine.id]: true, [team.id]: true, [hrs.id]: false });
    assert.deepEqual(await can(w.sup), { [mine.id]: false, [team.id]: false });
    assert.equal((await rpc(w, w.hr, 'decide_od', { p_id: mine.id, p_approve: true })).status, 'approved');
    assert.equal((await rpc(w, w.hr2, 'decide_od', { p_id: hrs.id, p_approve: false })).status, 'rejected');
    assert.equal((await rpc(w, w.hr, 'decide_od', { p_id: team.id, p_approve: true }, '09:00', '2026-12-30')).status, 'approved', 'HR has no 7-day limit');
    assert.deepEqual((await w.db.attendanceOf(w.e1)).map((m) => [m.att_date, m.status]), [[D, 'OD']]);
  });

  test('check-in outside every zone works inside the window, and gets out_of_zone before it and after it; a zone is still noted', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1);  // 11:00 to 15:00
    await approved(w, w.e2);
    await approved(w, w.wfh);
    await rejectsWith(rpc(w, w.e1, 'check_in', pos(SITE), '10:59'), 'out_of_zone');
    await rejectsWith(rpc(w, w.e2, 'check_in', pos(SITE), '15:01'), 'out_of_zone');
    const a = await rpc(w, w.e1, 'check_in', pos(SITE), '11:00');
    assert.deepEqual([a.in_zone_id, a.zone_name], [null, null]);
    const b = await rpc(w, w.e2, 'check_in', pos(HQ), '14:59');
    assert.equal(b.zone_name, 'Head office', 'inside a zone in the window: the zone is noted');
    assert.equal((await rpc(w, w.wfh, 'check_in', pos(SITE), '12:00')).zone_name, null);
    assert.deepEqual((await w.db.attendanceOf(w.wfh)).map((m) => m.status), ['P'], 'inside the window a WFH person is not marked WFH');
  });

  test('an OD from before spec R (no times) still covers the whole day', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1, null, null);
    assert.equal((await rpc(w, w.e1, 'check_in', pos(SITE), '09:05')).in_zone_id, null);
    for (const hm of ['09:10', '13:00', '17:59', '18:05']) assert.equal((await rpc(w, w.e1, 'ping_location', pos(SITE), hm)).check_out, null, hm);
    assert.equal(iso((await rpc(w, w.e1, 'ping_location', pos(SITE), '18:10')).check_out), null);
  });

  test('inside the window pings never check out, even for a check-in made inside a zone', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1);
    await rpc(w, w.e1, 'check_in', pos(HQ), '10:00');
    for (const hm of ['11:00', '11:05', '13:00', '15:00:59']) {
      const r = await rpc(w, w.e1, 'ping_location', pos(SITE), hm);
      assert.deepEqual([r.check_out, r.first_out_at], [null, null], hm);
    }
  });

  test('after the window two outside readings check out a person checked in at the site, stamped at the OD end', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1);
    const [{ s }] = await w.db.sql('select private.out_secs() as s');
    await rpc(w, w.e1, 'check_in', pos(SITE), '11:30');
    const first = await rpc(w, w.e1, 'ping_location', pos(SITE), '15:01');
    assert.deepEqual([first.check_out, iso(first.first_out_at)], [null, T('15:01')]);
    const second = await rpc(w, w.e1, 'ping_location', pos(SITE), `15:0${1 + Math.ceil(s / 60)}`);
    assert.deepEqual([iso(second.check_out), second.auto_out], [T('15:00'), true]);
  });

  test('after the window the stamp is the last time inside a zone when that is later than the OD end', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1);
    const [{ s }] = await w.db.sql('select private.out_secs() as s');
    await rpc(w, w.e1, 'check_in', pos(SITE), '11:30');
    await rpc(w, w.e1, 'ping_location', pos(HQ), '15:30');
    await rpc(w, w.e1, 'ping_location', pos(SITE), '16:00');
    const r = await rpc(w, w.e1, 'ping_location', pos(SITE), `16:0${Math.ceil(s / 60)}`);
    assert.deepEqual([iso(r.check_out), r.auto_out], [T('15:30'), true]);
  });

  test('an outside reading from before the window does not count after it: two new readings are needed', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1);
    const [{ s }] = await w.db.sql('select private.out_secs() as s');
    await rpc(w, w.e1, 'check_in', pos(HQ), '10:00');
    assert.equal(iso((await rpc(w, w.e1, 'ping_location', pos(SITE), '10:59')).first_out_at), T('10:59'));
    const a = await rpc(w, w.e1, 'ping_location', pos(SITE), '15:01');
    assert.deepEqual([a.check_out, iso(a.first_out_at)], [null, T('15:01')]);
    const b = await rpc(w, w.e1, 'ping_location', pos(SITE), `15:0${1 + Math.ceil(s / 60)}`);
    assert.equal(iso(b.check_out), T('15:00'));
  });

  test('the 18:30 job closes an OD day at the OD end when nobody saw the person inside a zone after it; otherwise as before', async (t) => {
    const w = await world(t);
    const open = (who, onAt, lastInside = null) => w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, on_at, last_inside_at)
      values ($1, $2, $3, $3, $4)`, [who.id, D, T(onAt), lastInside && T(lastInside)]);
    await approved(w, w.e1); await open(w.e1, '11:30');                // no sighting: 15:00
    await approved(w, w.e2); await open(w.e2, '10:00', '14:00');       // last inside within the window: 15:00
    await approved(w, w.wfh); await open(w.wfh, '11:30', '16:00');     // seen inside after the window: 18:30
    await approved(w, w.e4, null, null); await open(w.e4, '11:30');   // whole-day OD: 18:30
    await open(w.free, '11:30');                                       // no OD: 18:30
    await approved(w, w.hr2); await open(w.hr2, '16:00');              // ON again after the window: never before the last ON
    assert.equal((await w.db.withClock(T('18:30:05'), () => w.db.sql('select private.auto_checkout() as n')))[0].n, 6);
    const out = async (who) => { const r = await row(w, who); return [iso(r.check_out), r.auto_out]; };
    assert.deepEqual(await out(w.e1), [T('15:00'), true]);
    assert.deepEqual(await out(w.e2), [T('15:00'), true]);
    assert.deepEqual(await out(w.wfh), [T('18:30'), true]);
    assert.deepEqual(await out(w.e4), [T('18:30'), true]);
    assert.deepEqual(await out(w.free), [T('18:30'), true]);
    assert.deepEqual(await out(w.hr2), [T('16:00'), true]);
  });

  test('night_close closes a day the 18:30 job missed the same way', async (t) => {
    const w = await world(t);
    await approved(w, w.e1);
    await approved(w, w.e2);
    await w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, on_at, last_inside_at) values
      ($1, $3, $4, $4, null), ($2, $3, $4, $4, $5)`, [w.e1.id, w.e2.id, D, T('11:30'), T('17:00')]);
    assert.equal((await w.db.withClock(T('00:05', '2026-12-17'), () => w.db.sql('select private.night_close() as n')))[0].n, 2);
    assert.deepEqual([iso((await row(w, w.e1)).check_out), iso((await row(w, w.e2)).check_out)], [T('15:00'), T('18:30')]);
  });

  test('my_zones: od is the window today ({from, to}), both null for a whole-day OD, and null without an approved OD today', async (t) => {
    const w = await world(t);
    await approved(w, w.e1, 605, 765);
    await approved(w, w.e2, null, null);
    await w.db.sql(`insert into public.od_requests (employee_id, att_date, place, reason, requested_by, from_min, to_min) values ($1, $2, 'S', 'R', $1, 600, 700)`, [w.e4.id, D]);
    await approved(w, w.wfh, 600, 700, '2026-12-17');
    const od = async (who) => { const r = await rpc(w, who, 'my_zones', {}, '10:00'); assert.ok(!('on_od_today' in r)); return r.od; };
    assert.deepEqual(await od(w.e1), { from: '10:05', to: '12:45' });
    assert.deepEqual(await od(w.e2), { from: null, to: null });
    assert.equal(await od(w.e4), null, 'pending');
    assert.equal(await od(w.wfh), null, 'tomorrow\'s');
    assert.equal(await od(w.free), null);
  });
});
