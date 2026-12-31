// Slice O and P forms, pure rules: OD request, overtime entry, permission (js/extra-rules.js). The server checks everything again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { odWindowText, odProblem, overtimeProblem, permissionProblem, permissionsInMonth, FREE_PERMISSIONS, odText, overtimeText, permissionText, minutesBetween } from '../js/extra-rules.js';

const T = '2026-12-17'; // a Thursday
const HOL = new Set(['2026-12-25']);

test('EX-01 minutesBetween reads HH:MM; empty or backwards is 0', () => {
  assert.equal(minutesBetween('10:00', '11:30'), 90);
  assert.equal(minutesBetween('11:30', '10:00'), 0);
  assert.equal(minutesBetween('', '10:00'), 0);
});

test('EX-02 OD: a day from 7 back to 90 ahead, a place and a reason in plain text', () => {
  const ok = { date: T, from: '10:00', to: '16:00', place: 'Site B, Hosur', reason: 'Pour supervision', today: T };
  assert.equal(odProblem(ok), '');
  assert.match(odProblem({ ...ok, date: '2026-12-09' }), /7 days/);
  assert.match(odProblem({ ...ok, date: '2027-03-18' }), /90 days/);
  assert.equal(odProblem({ ...ok, date: '2027-03-17' }), '');
  assert.match(odProblem({ ...ok, place: ' ' }), /place/i);
  assert.match(odProblem({ ...ok, place: 'x'.repeat(101) }), /100/);
  assert.match(odProblem({ ...ok, reason: '' }), /reason/i);
  assert.match(odProblem({ ...ok, reason: 'a\u200Bb' }), /plain text/);
});

test('EX-03 overtime: today back 31 days, not ahead of now, to after from, plain note', () => {
  const ok = { date: T, from: '18:30', to: '20:00', note: 'Slab casting', today: T, now: '21:00' };
  assert.equal(overtimeProblem(ok), '');
  assert.match(overtimeProblem({ ...ok, date: '2026-11-15' }), /31 days/);
  assert.match(overtimeProblem({ ...ok, date: '2026-12-18' }), /not happened|future|ahead/i);
  assert.match(overtimeProblem({ ...ok, to: '21:30' }), /not happened/i); // later than now today
  assert.match(overtimeProblem({ ...ok, to: '18:30' }), /after/i);
  assert.match(overtimeProblem({ ...ok, from: '' }), /from/i);
  assert.match(overtimeProblem({ ...ok, note: '' }), /note/i);
  assert.equal(overtimeProblem({ ...ok, date: '2026-12-16', to: '23:00' }), ''); // an earlier day: any time
});

test('EX-04 permission: a working day, at most 2 hours, from before to, within 7 back to 90 ahead', () => {
  const ok = { date: T, from: '10:00', to: '11:30', reason: 'Bank', today: T, holidays: HOL };
  assert.equal(permissionProblem(ok), '');
  assert.equal(permissionProblem({ ...ok, to: '12:00' }), '');
  assert.match(permissionProblem({ ...ok, to: '12:01' }), /more than 2 hours.*half-day leave/i);
  assert.match(permissionProblem({ ...ok, to: '10:00' }), /after/i);
  assert.match(permissionProblem({ ...ok, date: '2026-12-20' }), /Sunday or a company holiday/);
  assert.match(permissionProblem({ ...ok, date: '2026-12-25' }), /Sunday or a company holiday/);
  assert.match(permissionProblem({ ...ok, date: '2026-12-09' }), /7 days/);
  assert.match(permissionProblem({ ...ok, reason: ' ' }), /reason/i);
});

test('EX-05 permissions in the calendar month: waiting and approved count, rejected and cancelled do not; the 3rd costs half a day', () => {
  const list = [
    { att_date: '2026-12-02', status: 'approved' },
    { att_date: '2026-12-10', status: 'pending' },
    { att_date: '2026-12-11', status: 'rejected' },
    { att_date: '2026-12-12', status: 'cancelled' },
    { att_date: '2026-11-30', status: 'approved' },
  ];
  assert.deepEqual(permissionsInMonth(list, '2026-12-20'), { used: 2, free: FREE_PERMISSIONS, over: true, text: 'Permissions this month: 2 of 2 free', warning: 'This permission will cost half a day.' });
  const one = permissionsInMonth(list.slice(0, 1), '2026-12-20');
  assert.equal(one.text, 'Permissions this month: 1 of 2 free');
  assert.equal(one.over, false);
  assert.equal(one.warning, '');
  assert.equal(permissionsInMonth(list, '2026-11-20').used, 1);
});

test('EX-06 plain-words texts for the lists', () => {
  assert.equal(odText({ place: 'Site B, Hosur' }), 'On duty at Site B, Hosur', 'an old request has no times');
  assert.equal(odText({ place: 'Site B, Hosur', from: '10:00', to: '16:00' }), 'On duty at Site B, Hosur, 10:00 AM to 4:00 PM');
  assert.equal(overtimeText({ from: '18:00', to: '21:30', minutes: 210 }), 'Overtime 6:00 PM to 9:30 PM (3 h 30 min)');
  assert.equal(permissionText({ from: '10:00', to: '11:30', minutes: 90 }), 'Permission 10:00 AM to 11:30 AM (1 h 30 min)');
});

test('EX-07 OD is not offered for a Sunday or a company holiday', () => {
  const base = { from: '10:00', to: '16:00', place: 'Site B', reason: 'Pour', today: '2026-12-16' };
  assert.match(odProblem({ ...base, date: '2026-12-20' }), /Sunday or a company holiday/); // a Sunday
  assert.match(odProblem({ ...base, date: '2026-12-25', holidays: new Set(['2026-12-25']) }), /Sunday or a company holiday/);
  assert.equal(odProblem({ ...base, date: '2026-12-25' }), ''); // not a listed holiday here
  assert.equal(odProblem({ ...base, date: '2026-12-21' }), '');
});

const HW = { id: 9, att_date: '2026-12-20', status: 'pending', reason: null, earns: true, check_in: '2026-12-20T03:30:00Z', lunch_start: '2026-12-20T07:30:00Z', lunch_end: '2026-12-20T08:15:00Z', check_out: '2026-12-20T12:30:00Z' };

test('EX-08 holiday work reads as 12-hour times and hours worked; a missing check-out says so', async () => {
  const { holidayWorkText } = await import('../js/extra-rules.js');
  assert.equal(holidayWorkText(HW), 'Holiday work: in 9:00 AM, out 6:00 PM, worked 8 h 15 min');
  assert.equal(holidayWorkText({ ...HW, lunch_start: null, lunch_end: null, check_out: null }), 'Holiday work: in 9:00 AM, no check-out yet');
  assert.equal(holidayWorkText({ ...HW, check_in: null, check_out: null, lunch_start: null, lunch_end: null }), 'Holiday work: no check-in time on record');
});

test('EX-09 what the employee reads: waiting, approved with or without comp-off, not approved with the reason, marked by HR', async () => {
  const { holidayWorkStatus } = await import('../js/extra-rules.js');
  assert.equal(holidayWorkStatus(HW), 'Waiting for HR');
  assert.equal(holidayWorkStatus({ ...HW, status: 'approved', earns: true }), 'Approved: comp-off added');
  assert.equal(holidayWorkStatus({ ...HW, status: 'approved', earns: false }), 'Approved');
  assert.equal(holidayWorkStatus({ ...HW, status: 'rejected', reason: 'Not on the roster' }), 'Not approved: Not on the roster');
  assert.equal(holidayWorkStatus({ ...HW, status: 'closed' }), 'Marked by HR');
});

test('EX-10 rejecting needs a plain-text reason of 1 to 300 characters', async () => {
  const { holidayRejectProblem } = await import('../js/extra-rules.js');
  assert.equal(holidayRejectProblem('Not on the roster'), '');
  assert.match(holidayRejectProblem('  '), /reason/i);
  assert.match(holidayRejectProblem('x'.repeat(301)), /300/);
  assert.match(holidayRejectProblem('a\u200Bb'), /plain text/);
});

test('EX-20 overtimeDayText shows the day\'s check-in and check-out in 12-hour form and marks the automatic 6:00 PM check-out', async () => {
  const { overtimeDayText } = await import('../js/extra-rules.js');
  assert.equal(overtimeDayText({ check_in: '2026-12-15T03:30:00Z', check_out: '2026-12-15T12:30:00Z', auto_out: true }), 'Checked in 9:00 AM, out 6:00 PM (automatic)');
  assert.equal(overtimeDayText({ check_in: '2026-12-15T03:30:00Z', check_out: '2026-12-15T15:00:00Z', auto_out: false }), 'Checked in 9:00 AM, out 8:30 PM');
  assert.equal(overtimeDayText({ check_in: '2026-12-15T03:30:00Z', check_out: null, auto_out: false }), 'Checked in 9:00 AM, no check-out yet');
  assert.equal(overtimeDayText({ check_in: null, check_out: null, auto_out: false }), 'No check-in on record for this day');
  assert.equal(overtimeDayText({}), 'No check-in on record for this day', 'an older reply without the fields');
});

test('EX-21 the overtime form refuses a start before 6:30 PM before sending anything', () => {
  const ok = { date: '2026-12-16', from: '18:30', to: '20:00', note: 'Slab', today: T, now: '12:00' };
  assert.equal(overtimeProblem(ok), '');
  assert.match(overtimeProblem({ ...ok, from: '18:29' }), /6:30 PM or later/);
});

test('EX-22 overtime_outside says overtime starts at 6:30 PM or later (no check-in needed since the one switch)', async () => {
  const { errorText } = await import('../js/dom.js');
  const ERRORS = { overtime_outside: errorText({ code: 'overtime_outside' }) };
  assert.match(ERRORS.overtime_outside, /6:30 PM or later/);
  assert.doesNotMatch(ERRORS.overtime_outside, /yourself/);
});

test('EX-23 an entry made by the switch reads as hours (HR\'s say so) with its three times; a typed one keeps its range', () => {
  const auto = { auto: true, hr_set: false, from: '18:40', to: '20:10', minutes: 90, check_in: '2026-12-17T03:30:00Z', check_out: '2026-12-17T14:40:00Z', auto_out: false, last_inside_at: '2026-12-17T14:35:00Z' };
  assert.equal(overtimeText(auto), 'Overtime 1 h 30 min');
  assert.equal(overtimeText({ ...auto, minutes: 120, hr_set: true }), 'Overtime 2 h 00 min, set by HR');
  assert.equal(overtimeText({ auto: false, hr_set: false, from: '18:30', to: '20:00', minutes: 90 }), 'Overtime 6:30 PM to 8:00 PM (1 h 30 min)');
  return import('../js/extra-rules.js').then(({ overtimeDayText }) => {
    assert.equal(overtimeDayText(auto), 'ON 6:40 PM, last OFF 8:10 PM, last seen inside 8:05 PM');
  });
});

// ---------- Spec R2: OD with a time window ----------
test('EX-R2a the OD form needs From and To: both times, To after From, and no later than 6:30 PM', () => {
  const ok = { date: T, from: '10:00', to: '16:00', place: 'Site B', reason: 'Pour', today: T };
  assert.equal(odProblem(ok), '');
  assert.match(odProblem({ ...ok, from: '' }), /From/);
  assert.match(odProblem({ ...ok, to: '' }), /To/);
  assert.match(odProblem({ ...ok, to: '10:00' }), /To must be after From/);
  assert.match(odProblem({ ...ok, to: '09:30' }), /To must be after From/);
  assert.match(odProblem({ ...ok, to: '18:31' }), /6:30 PM/);
  assert.equal(odProblem({ ...ok, from: '09:00', to: '18:30' }), '', '6:30 PM itself is allowed');
  assert.match(odProblem({ ...ok, from: '18:00', to: '19:00' }), /6:30 PM/);
});

test('EX-R2b the sentence for an approved OD day: the window, anywhere inside it, a work zone after it', () => {
  assert.equal(odWindowText({ from: '10:00', to: '16:00' }), 'OD today, 10:00 AM to 4:00 PM: check-in works anywhere in this time. After 4:00 PM, be inside a work zone or you are checked out.');
  assert.equal(odWindowText({ from: '09:00:00', to: '18:30:00' }), 'OD today, 9:00 AM to 6:30 PM: check-in works anywhere in this time. After 6:30 PM, be inside a work zone or you are checked out.');
  assert.equal(odWindowText({ from: null, to: null }), 'OD today: check-in works anywhere all day.', 'an old request without times covers the whole day');
});
