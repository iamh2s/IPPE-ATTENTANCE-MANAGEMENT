// Sunday and company-holiday wording and the staff Sunday switch (js/checkin-rules.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holidayCard, SUNDAY_CLOSED, HOLIDAY_WORK } from '../js/checkin-rules.js';

const SUN = '2026-12-20';
const THU = '2026-12-24';
const HOL = new Set(['2026-12-25']);

test('CR-01 staff on a Sunday: the switch is closed with the owner\'s sentence; supervisors are staff too unless labour', () => {
  assert.deepEqual(holidayCard({ date: SUN, worker: 'staff' }), { closed: true, note: 'Today is Sunday, a holiday. Check-in is not available.' });
  assert.deepEqual(holidayCard({ date: SUN }), { closed: true, note: SUNDAY_CLOSED });
});

test('CR-02 labour on a Sunday checks in and the work goes to HR', () => {
  assert.deepEqual(holidayCard({ date: SUN, worker: 'labour' }), { closed: false, note: HOLIDAY_WORK });
  assert.equal(HOLIDAY_WORK, 'Today is a holiday. Your work today goes to HR for approval.');
});

test('CR-03 a company holiday: everyone, staff included, may check in and the work goes to HR', () => {
  assert.deepEqual(holidayCard({ date: '2026-12-25', holidays: HOL, worker: 'staff' }), { closed: false, note: HOLIDAY_WORK });
  assert.deepEqual(holidayCard({ date: '2026-12-25', holidays: HOL, worker: 'labour' }), { closed: false, note: HOLIDAY_WORK });
});

test('CR-04 a normal working day has no note and is open', () => {
  assert.deepEqual(holidayCard({ date: THU, holidays: HOL, worker: 'staff' }), { closed: false, note: '' });
});

test('CR-05 a company holiday that falls on a Sunday is still closed for staff', () => {
  assert.equal(holidayCard({ date: SUN, holidays: new Set([SUN]), worker: 'staff' }).closed, true);
});
