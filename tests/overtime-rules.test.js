import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursText, timesText, parseHours, monthTotals, OT_MAX } from '../js/overtime-rules.js';

const auto = { auto: true, hr_set: false, from: '18:40', to: '20:10', minutes: 90, check_out: '2026-12-17T14:40:00Z', auto_out: false, last_inside_at: '2026-12-17T14:35:00Z' };

test('OR-01 hours read from the entry; HR\'s hours say so', () => {
  assert.equal(hoursText(auto), '1 h 30 min');
  assert.equal(hoursText({ ...auto, minutes: 120, hr_set: true }), '2 h 00 min, set by HR');
});

test('OR-02 a switch entry shows first ON, last OFF and last seen inside; a typed one shows its times', () => {
  assert.equal(timesText(auto), 'ON 6:40 PM, last OFF 8:10 PM, last seen inside 8:05 PM');
  assert.equal(timesText({ ...auto, auto_out: true, last_inside_at: null }), 'ON 6:40 PM, last OFF 8:10 PM (automatic)');
  assert.equal(timesText({ ...auto, check_out: null, last_inside_at: null }), 'ON 6:40 PM, not OFF yet');
  assert.equal(timesText({ auto: false, from: '18:30', to: '20:00' }), '6:30 PM to 8:00 PM');
});

test('OR-03 HR types 2, 2.5 or 2:30; anything else or over 8 hours is refused in words', () => {
  assert.deepEqual(parseHours('2'), { minutes: 120 });
  assert.deepEqual(parseHours(' 2.5 '), { minutes: 150 });
  assert.deepEqual(parseHours('2:30'), { minutes: 150 });
  assert.deepEqual(parseHours('0'), { minutes: 0 });
  assert.deepEqual(parseHours('8'), { minutes: OT_MAX });
  for (const bad of ['', 'abc', '-1', '2:75', '8.5', '9', '1e2', null]) assert.ok(parseHours(bad).problem, String(bad));
  assert.match(parseHours('9').problem, /at most 8 hours/);
});

test('OR-04 the month adds approved and waiting minutes of that month only', () => {
  const list = [
    { att_date: '2026-12-02', status: 'approved', minutes: 120 },
    { att_date: '2026-12-09', status: 'approved', minutes: 60 },
    { att_date: '2026-12-10', status: 'pending', minutes: 45 },
    { att_date: '2026-12-11', status: 'rejected', minutes: 300 },
    { att_date: '2026-11-30', status: 'approved', minutes: 500 },
  ];
  assert.deepEqual(monthTotals(list, '2026-12'), { approved: 180, waiting: 45 });
});

test('OR-05 the reason for changing hours is required, plain text, at most 300 characters', async () => {
  const { reasonProblem } = await import('../js/overtime-rules.js');
  assert.equal(reasonProblem(' Phone off '), '');
  for (const bad of ['', '   ', null, 'a'.repeat(301), 'two\nlines']) assert.ok(reasonProblem(bad), String(bad));
});
