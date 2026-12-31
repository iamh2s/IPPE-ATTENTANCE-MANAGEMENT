import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLate, lateDays, netMinutes, lunchMinutes, isShort, overtimeMinutes, fmtHours, fmtTime, stage, isMissed, dayNotes, actionText, indiaDate, RULES } from '../js/hours.js';

// India is UTC+5:30, so 09:15 IST is 03:45 UTC.
const T = (hm, day = '2026-12-16') => `${day}T${hm}:00Z`;

test('late means the India clock minute is after 09:15, so 09:16:00 or later', () => {
  assert.equal(isLate('2026-12-16T03:45:00Z'), false);
  assert.equal(isLate('2026-12-16T03:45:01Z'), false, '09:15:01 shows as 09:15, so it is not late');
  assert.equal(isLate('2026-12-16T03:45:59.9+00:00'), false, 'the real reply format');
  assert.equal(isLate('2026-12-16T03:46:00+00:00'), true);
  assert.equal(isLate('2026-12-16T09:16:00.123456+05:30'), true);
  assert.equal(isLate('2026-12-16T03:30:00Z'), false); // 9:00
  assert.equal(isLate('2026-12-16T12:59:00Z'), true);  // 18:29, the last minute before overtime
  assert.equal(isLate('2026-12-16T18:29:00Z'), false); // 23:59: an ON from 18:30 is overtime, never late
});

test('times show in India time (the formatter pins Asia/Kolkata, whatever zone the device is set to)', () => {
  assert.equal(fmtTime(T('03:50')), '09:20');
  assert.equal(fmtTime(T('18:29')), '23:59');
  assert.equal(fmtTime(T('18:31')), '00:01');
});

test('net hours of an old day: a lunch at 12:30, 13:00 or 14:00 gives the same day', () => {
  for (const start of ['07:00', '07:30', '08:30']) {
    const [h, m] = start.split(':').map(Number);
    const end = `${String(h + 1).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    const r = { check_in: T('03:30'), lunch_start: T(start), lunch_end: T(end), check_out: T('12:30') };
    assert.equal(lunchMinutes(r), 60);
    assert.equal(netMinutes(r), 480, start);
  }
});

test('no lunch deducts nothing; an unfinished lunch deducts nothing; no check-out gives null', () => {
  assert.equal(netMinutes({ check_in: T('03:30'), check_out: T('12:30') }), 540);
  assert.equal(lunchMinutes({ lunch_start: T('07:00'), lunch_end: null }), 0);
  assert.equal(netMinutes({ check_in: T('03:30') }), null);
  assert.equal(netMinutes(undefined), null);
});

test('short and overtime; an old day with a long lunch still deducts all of it', () => {
  const day = { check_in: T('03:30'), lunch_start: T('07:00'), lunch_end: T('08:25'), check_out: T('12:30') };
  assert.equal(lunchMinutes(day), 85);
  assert.equal(netMinutes(day), 455);
  assert.equal(isShort(455), true);
  assert.equal(isShort(480), false);
  assert.equal(isShort(null), false);
  assert.equal(overtimeMinutes(540), 60);
  assert.equal(overtimeMinutes(480), 0);
  assert.equal(overtimeMinutes(null), 0);
});

test('a past day with a check-in and no check-out is a missed check-out: no hours, no overtime', () => {
  const past = { att_date: '2026-12-15', check_in: T('03:30', '2026-12-15') };
  assert.equal(isMissed(past, '2026-12-16'), true);
  assert.equal(netMinutes(past), null);
  assert.equal(overtimeMinutes(netMinutes(past)), 0);
  assert.equal(isShort(netMinutes(past)), false);
  assert.equal(isMissed({ ...past, att_date: '2026-12-16' }, '2026-12-16'), false, 'today is still open');
  assert.equal(isMissed({ ...past, check_out: T('12:30', '2026-12-15') }, '2026-12-16'), false);
  assert.equal(isMissed(undefined, '2026-12-16'), false);
});

test('hours text', () => {
  assert.equal(fmtHours(485), '8 h 05 min');
  assert.equal(fmtHours(480), '8 h 00 min');
  assert.equal(fmtHours(45), '45 min');
  assert.equal(fmtHours(0), '0 min');
});

test('stage is in, working or done', () => {
  const base = { check_in: T('03:30') };
  assert.equal(stage(undefined), 'in');
  assert.equal(stage(base), 'working');
  assert.equal(stage({ ...base, lunch_start: T('07:00') }), 'working', 'an old lunch row changes nothing');
  assert.equal(stage({ ...base, check_out: T('12:30') }), 'done');
});

test('H-01 the net time is rounded once: 7 h 59 min 30 s is 7 h 59 min, not 8 h', () => {
  const r = { check_in: '2026-12-16T03:30:00Z', check_out: '2026-12-16T11:29:30Z' };
  assert.equal(netMinutes(r), 479);
  assert.equal(fmtHours(netMinutes(r)), '7 h 59 min');
});

test('H-02 a lunch of 59 min 40 s and a day of 8 h 59 min 50 s: the total less the lunch is rounded once', () => {
  const r = { check_in: '2026-12-16T03:30:00Z', lunch_start: '2026-12-16T07:00:00Z', lunch_end: '2026-12-16T07:59:40Z', check_out: '2026-12-16T12:29:50Z' };
  assert.equal(netMinutes(r), 480, '8:59:50 total minus 0:59:40 = 8:00:10');
});

test('H-03 indiaDate is the India calendar date, not the device date', () => {
  assert.equal(indiaDate(new Date('2026-12-16T18:29:59Z')), '2026-12-16');
  assert.equal(indiaDate(new Date('2026-12-16T18:30:00Z')), '2026-12-17');
  assert.equal(indiaDate(new Date('2026-12-16T00:00:00Z')), '2026-12-16');
});

const full = { att_date: '2026-12-15', check_in: '2026-12-15T03:30:00Z', lunch_start: '2026-12-15T07:00:00Z', lunch_end: '2026-12-15T08:00:00Z', check_out: '2026-12-15T12:30:00Z' };

test('H-04 a normal day has no notes', () => {
  assert.deepEqual(dayNotes(full, '2026-12-16'), []);
  assert.deepEqual(dayNotes(undefined, '2026-12-16'), []);
});

test('H-05 notes: short, overtime, auto, missed, and nothing about lunch — one wording for the card and the My page', () => {
  assert.deepEqual(dayNotes({ ...full, check_out: '2026-12-15T12:00:00Z' }, '2026-12-16'), ['Short by 30 min']);
  assert.deepEqual(dayNotes({ ...full, check_out: '2026-12-15T13:30:00Z' }, '2026-12-16'), ['Overtime 1 h 00 min']);
  assert.deepEqual(dayNotes({ ...full, lunch_start: null, lunch_end: null, check_out: '2026-12-15T12:30:00Z' }, '2026-12-16'), ['Overtime 1 h 00 min'], 'no lunch is not a note');
  assert.deepEqual(dayNotes({ ...full, lunch_end: '2026-12-15T08:25:00Z', check_out: '2026-12-15T12:55:00Z' }, '2026-12-16'), [], 'a long old lunch is not a note either');
  assert.deepEqual(dayNotes({ ...full, check_out: '2026-12-15T13:30:00Z', auto_out: true }, '2026-12-16'), ['Auto check-out, no overtime']);
  assert.deepEqual(dayNotes({ att_date: '2026-12-15', check_in: full.check_in }, '2026-12-16'), ['Missed check-out']);
  assert.deepEqual(dayNotes({ att_date: '2026-12-16', check_in: full.check_in }, '2026-12-16'), [], 'today is still open');
});

test('H-06 the status line after an action carries the result', () => {
  const r = { check_in: '2026-12-16T03:50:00Z', lunch_start: '2026-12-16T07:00:00Z', lunch_end: '2026-12-16T07:50:00Z', check_out: '2026-12-16T12:25:00Z' };
  assert.equal(actionText('check_in', r), 'Checked in at 9:20 AM (late).');
  assert.equal(actionText('check_in', { check_in: '2026-12-16T03:30:00Z' }), 'Checked in at 9:00 AM.');
  assert.throws(() => actionText('start_lunch', r), 'no lunch action any more');
  assert.equal(actionText('check_out', r), 'Checked out at 5:55 PM. Worked 7 h 45 min.');
});

test('H-07 the full day is the one rule, 480 minutes', () => {
  assert.equal(RULES.fullMin, 480);
});

test('late days count only working days: not Sundays, not days marked HL or PERM', () => {
  const late = (d) => ({ att_date: d, check_in: `${d}T04:00:00Z` }); // 09:30
  const ok = { att_date: '2026-12-16', check_in: '2026-12-16T03:30:00Z' }; // 09:00, on time
  const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-20']; // 20 Dec is a Sunday
  const rows = [ok, ...days.filter((d) => d !== '2026-12-16').map(late)];
  assert.equal(lateDays(rows, []), 4, 'the Sunday is not counted');
  assert.equal(lateDays(rows, [{ att_date: '2026-12-14', status: 'HL' }]), 3, 'half-day leave');
  assert.equal(lateDays(rows, [{ att_date: '2026-12-15', status: 'PERM' }]), 3, 'permission');
  assert.equal(lateDays(rows, [{ att_date: '2026-12-17', status: 'P' }, { att_date: '2026-12-18', status: 'WFH' }]), 4, 'other marks still count');
  assert.equal(lateDays(rows), 4, 'no marks given');
});

// The deduction is not in actionText: it needs the person's marks (PERM, HL), so the card adds it (checkin.js).
test('H-07 the status line after check-in says "(late)" only on a normal day', () => {
  const r = { check_in: '2026-12-16T04:30:00Z' }; // 10:00 AM
  assert.equal(actionText('check_in', r), 'Checked in at 10:00 AM (late).');
  assert.equal(actionText('check_in', r, false), 'Checked in at 10:00 AM (late).');
  assert.equal(actionText('check_in', r, true), 'Checked in at 10:00 AM.', 'a Sunday or company holiday');
});

test('H-20 hours are first in to last out minus the time switched OFF; old days without away_secs are unchanged', () => {
  const day = { check_in: T('03:30'), check_out: T('12:30') }; // 9:00 AM to 6:00 PM
  assert.equal(netMinutes(day), 540);
  assert.equal(netMinutes({ ...day, away_secs: 3600 }), 480);
  assert.equal(netMinutes({ ...day, away_secs: 3629 }), 479, 'rounded down once, on the whole sum');
  assert.equal(netMinutes({ check_in: T('03:30'), check_out: T('03:35'), away_secs: 3600 }), 0, 'never below zero');
});

test('H-21 the notes say how long the switch was OFF; nothing when it was not', () => {
  const day = { att_date: '2026-12-16', check_in: T('03:30'), check_out: T('12:30'), away_secs: 2700 };
  assert.ok(dayNotes(day, '2026-12-16').includes('Switched off 45 min'));
  assert.ok(!dayNotes({ ...day, away_secs: 0 }, '2026-12-16').some((n) => /Switched off/.test(n)));
});

test('H-22 6:30 PM is one constant, and nowMin reads the India clock', async () => {
  const { EVENING_MIN, nowMin } = await import('../js/hours.js');
  assert.equal(EVENING_MIN, 1110);
  assert.equal(nowMin(new Date('2026-12-16T13:00:00Z')), 1110, '13:00 UTC is 6:30 PM in India');
});

test('H-23 an ON from 6:30 PM is overtime, never late; ON again later in the day is not "late" either', () => {
  assert.equal(isLate(T('13:30')), false, '7:00 PM');
  assert.equal(isLate(T('12:59')), true, '6:29 PM is still before overtime');
  assert.equal(isLate(T('04:30')), true, '10:00 AM is still late');
  const eve = { check_in: T('13:30'), on_at: T('13:30') };
  assert.equal(actionText('check_in', eve), 'Overtime from 7:00 PM.');
  assert.equal(actionText('check_in', eve, true), 'Checked in at 7:00 PM.', 'a Sunday or holiday has no overtime and no late');
  assert.equal(actionText('check_in', { check_in: T('03:30'), on_at: T('03:30') }), 'Checked in at 9:00 AM.');
  assert.equal(actionText('check_in', { check_in: T('04:30'), on_at: T('04:30') }), 'Checked in at 10:00 AM (late).');
  assert.equal(actionText('check_in', { check_in: T('04:30'), on_at: T('08:30') }), 'Checked in at 2:00 PM.', 'ON again: this ON\'s time, no late');
});
