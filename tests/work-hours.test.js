import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setWorkRules, ruleOn, isLate, isShort, overtimeMinutes, lunchOverMinutes, dayNotes, dayRuleText, RULES } from '../js/hours.js';

// India is UTC+5:30, so an offset-stamped string is the India clock time.
const at = (day, hm) => `${day}T${hm}:00+05:30`;

// Rules as get_work_rules returns them (snake_case rows).
const ROWS = [
  { effective_from: '2026-01-01', start_min: 540, grace_min: 15, full_min: 480, lunch_min: 60 },
  { effective_from: '2027-01-04', start_min: 600, grace_min: 15, full_min: 540, lunch_min: 45 },
];

test('with no rows loaded, the built-in rules apply and late starts at 09:16', () => {
  setWorkRules([]);
  assert.deepEqual(ruleOn('2026-12-16'), RULES);
  assert.equal(isLate(at('2026-12-16', '09:15')), false);
  assert.equal(isLate(at('2026-12-16', '09:16')), true);
});

test('a change applies from its date; the days before keep their rule', () => {
  setWorkRules(ROWS);
  assert.equal(ruleOn('2027-01-03').startMin, 540);
  assert.equal(ruleOn('2027-01-04').startMin, 600);
  assert.equal(isLate(at('2027-01-03', '09:16')), true, 'old day: 9:16 is late under 9:00 + 15');
  assert.equal(isLate(at('2027-01-04', '09:30')), false, 'new day: 9:30 is on time under 10:00 + 15');
  assert.equal(isLate(at('2027-01-04', '10:16')), true);
});

test('overtime is measured against the full day in force that day', () => {
  setWorkRules(ROWS);
  assert.equal(overtimeMinutes(500, { att_date: '2027-01-04' }), 0, 'full day is 540 from 4 Jan');
  assert.equal(overtimeMinutes(500, { att_date: '2027-01-03' }), 20, 'full day is 480 before 4 Jan');
});

test('a short day and the lunch allowance use the rule of that day', () => {
  setWorkRules(ROWS);
  assert.equal(isShort(500, '2027-01-04'), true);
  assert.equal(isShort(500, '2027-01-03'), false);
  const lunch = { att_date: '2027-01-04', lunch_start: at('2027-01-04', '13:00'), lunch_end: at('2027-01-04', '13:50') };
  assert.equal(lunchOverMinutes(lunch), 5, 'allowance 45 from 4 Jan');
  assert.equal(lunchOverMinutes({ ...lunch, att_date: '2027-01-03' }), 0, 'allowance 60 before 4 Jan');
});

test('the day notes read the rule of that day', () => {
  setWorkRules(ROWS);
  const row = { att_date: '2027-01-04', check_in: at('2027-01-04', '10:00'), check_out: at('2027-01-04', '17:30') };
  assert.deepEqual(dayNotes(row, '2027-01-05'), ['Short by 1 h 30 min', 'No lunch taken'], '450 net against a 540 full day');
});

test('the card text states the rules of the day, with the end of work worked out', () => {
  setWorkRules(ROWS);
  assert.equal(dayRuleText('2027-01-04'), 'Work is 10:00 AM to 7:45 PM. Late after 10:15 AM.');
  assert.equal(dayRuleText('2026-12-16'), 'Work is 9:00 AM to 6:00 PM. Late after 9:15 AM.');
});
