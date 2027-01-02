// Tester's gap tests for spec R2 (the OD window), found by mutating private.in_od, od_end, close_at and ping_location.
// Backend's tests/db/od_window.test.js covers the window itself; these cover what surrounds it: an OD of ANOTHER day, the time
// before the window starts, a sighting exactly at the OD end, the `inside` field of a ping reply, and a second request.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP, HQ, north } from './harness.js';

const D = '2026-12-16';  // a Wednesday
const T = (hm, day = D) => new Date(`${day}T${hm.length === 5 ? hm + ':00' : hm}+05:30`).toISOString();  // India time
const rpc = (w, who, name, args, hm = '09:00', day = D) => w.db.withClock(T(hm, day), () => w.db.rpc(who, name, args));
const SITE = north(HQ, 5000);
const pos = (p) => ({ p_lat: p.lat, p_lng: p.lng, p_accuracy: 20 });
const iso = (x) => (x == null ? null : new Date(x).toISOString());
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const row = async (w, who) => (await w.db.sql('select * from public.checkins where employee_id = $1', [who.id]))[0];
const approved = (w, who, from = 660, to = 900, day = D) => w.db.sql(`insert into public.od_requests
    (employee_id, att_date, place, reason, status, requested_by, decided_by, decided_at, from_min, to_min)
  values ($1, $2, 'Site B', 'Pour', 'approved', $1, $3, now(), $4, $5)`, [who.id, day, who.id === w.hr.id ? w.hr2.id : w.hr.id, from, to]);
const office = (w) => w.db.addZone({ by: w.hr, name: 'Head office', ...HQ });
const open = (w, who, onAt, lastInside = null) => w.db.sql(`insert into public.checkins (employee_id, att_date, check_in, on_at, last_inside_at)
  values ($1, $2, $3, $3, $4)`, [who.id, D, T(onAt), lastInside && T(lastInside)]);

describe('R2 gaps: what an OD does not do', { skip: SKIP }, () => {
  test('an approved OD of another day gives no check-in-anywhere today (yesterday, tomorrow, whole-day tomorrow)', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1, 660, 900, '2026-12-15');
    await approved(w, w.e2, 660, 900, '2026-12-17');
    await approved(w, w.e4, null, null, '2026-12-17');
    for (const who of [w.e1, w.e2, w.e4]) await rejectsWith(rpc(w, who, 'check_in', pos(SITE), '12:00'), 'out_of_zone', who.full_name);
  });

  test('an OD of another day does not move the evening close of today: 18:30 job and night_close close at 18:30', async (t) => {
    const w = await world(t);
    await approved(w, w.e1, 660, 900, '2026-12-15');  // yesterday's window
    await approved(w, w.e2, 660, 900, '2026-12-17');  // tomorrow's window
    await open(w, w.e1, '11:30');
    await open(w, w.e2, '11:30');
    assert.equal((await w.db.withClock(T('18:30:05'), () => w.db.sql('select private.auto_checkout() as n')))[0].n, 2);
    assert.deepEqual([iso((await row(w, w.e1)).check_out), iso((await row(w, w.e2)).check_out)], [T('18:30'), T('18:30')]);
    const x = await world(t);
    await approved(x, x.e1, 660, 900, '2026-12-15');
    await approved(x, x.e2, 660, 900, '2026-12-17');
    await open(x, x.e1, '11:30');
    await open(x, x.e2, '11:30');
    assert.equal((await x.db.withClock(T('00:05', '2026-12-17'), () => x.db.sql('select private.night_close() as n')))[0].n, 2);
    assert.deepEqual([iso((await row(x, x.e1)).check_out), iso((await row(x, x.e2)).check_out)], [T('18:30'), T('18:30')]);
  });

  test('before the window starts the ordinary rule holds: two outside readings check out a zone check-in, stamped at the last time inside', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1);  // 11:00 to 15:00
    const [{ s }] = await w.db.sql('select private.out_secs() as s');
    await rpc(w, w.e1, 'check_in', pos(HQ), '10:00');
    const a = await rpc(w, w.e1, 'ping_location', pos(SITE), '10:10');
    assert.deepEqual([a.check_out, iso(a.first_out_at)], [null, T('10:10')]);
    const b = await rpc(w, w.e1, 'ping_location', pos(SITE), hm(10 * 60 + 10 + Math.ceil(s / 60)));
    assert.deepEqual([iso(b.check_out), b.auto_out], [T('10:00'), true]);
  });

  test('a sighting inside a zone exactly at the OD end is not "after it": the 18:30 job closes at the OD end', async (t) => {
    const w = await world(t);
    await approved(w, w.e1);
    await open(w, w.e1, '11:30', '15:00:00');
    assert.equal((await w.db.withClock(T('18:30:05'), () => w.db.sql('select private.auto_checkout() as n')))[0].n, 1);
    assert.equal(iso((await row(w, w.e1)).check_out), T('15:00'));
  });

  test('ping reply: inside is null in the window, then false outside / true inside a zone once the window has ended', async (t) => {
    const w = await world(t);
    await office(w);
    await approved(w, w.e1);
    await rpc(w, w.e1, 'check_in', pos(SITE), '11:30');
    assert.equal((await rpc(w, w.e1, 'ping_location', pos(SITE), '12:00')).inside, null);
    assert.equal((await rpc(w, w.e1, 'ping_location', pos(SITE), '15:01')).inside, false);
    const r = await rpc(w, w.e1, 'ping_location', pos(HQ), '15:02');
    assert.deepEqual([r.inside, r.first_out_at, r.check_out], [true, null, null]);
  });

  test('request_od: a second request for a day with a waiting or an approved one is overlap', async (t) => {
    const w = await world(t);
    const ask = (p) => rpc(w, w.e1, 'request_od', { p: { att_date: D, place: 'Site B', reason: 'Pour', from: '11:00', to: '15:00', ...p } });
    const first = await ask({});
    await rejectsWith(ask({ from: '12:00', to: '13:00' }), 'overlap', 'waiting');
    await rpc(w, w.hr, 'decide_od', { p_id: first.id, p_approve: true });
    await rejectsWith(ask({ from: '12:00', to: '13:00' }), 'overlap', 'approved');
    await rpc(w, w.hr, 'decide_od', { p_id: (await rpc(w, w.e2, 'request_od', { p: { att_date: D, place: 'S', reason: 'R', from: '09:00', to: '10:00' } })).id, p_approve: false });
    assert.equal((await rpc(w, w.e2, 'request_od', { p: { att_date: D, place: 'S', reason: 'R', from: '09:00', to: '10:00' } })).status, 'pending', 'after a rejection a new one is fine');
  });
});
