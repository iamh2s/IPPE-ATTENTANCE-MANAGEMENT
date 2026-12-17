// Slice F, holidays: the pure rules (js/holidays-rules.js) and how the grid shows a holiday. The screen itself is in tests/holidays-screen.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holidayProblem, holidayName, isOffDay, NAME_MAX } from '../js/holidays-rules.js';
import { buildGrid } from '../js/grid.js';

const TODAY = '2026-12-16'; // a Wednesday
const ok = { date: '2026-12-25', name: 'Christmas', today: TODAY };

test('HF-01 a good holiday has no problem, and a name padded with spaces is fine (it is trimmed when sent)', () => {
  assert.equal(holidayProblem(ok), '');
  assert.equal(holidayProblem({ ...ok, name: '  Christmas ' }), '');
});

test('HF-02 the name is needed, and at most 60 characters', () => {
  assert.match(holidayProblem({ ...ok, name: '   ' }), /name/i);
  assert.equal(holidayProblem({ ...ok, name: 'x'.repeat(NAME_MAX) }), '');
  assert.match(holidayProblem({ ...ok, name: 'x'.repeat(NAME_MAX + 1) }), /60/);
});

test('HF-03 plain text only: controls, line breaks and invisible marks are refused', () => {
  for (const bad of ['Pon\ngal', 'Pon\tgal', 'Pon​gal', 'Pon‮gal', 'Pon\u0007gal', 'Pon﻿gal']) assert.match(holidayProblem({ ...ok, name: bad }), /plain text/i, JSON.stringify(bad));
  assert.equal(holidayProblem({ ...ok, name: 'Deepavali (Diwali), 2 days' }), '');
});

test('HF-04 the date must be a real day from one year back to two years ahead', () => {
  assert.match(holidayProblem({ ...ok, date: '' }), /date/i);
  assert.match(holidayProblem({ ...ok, date: '25/12/2026' }), /date/i);
  assert.match(holidayProblem({ ...ok, date: '2026-02-30' }), /date/i);
  assert.equal(holidayProblem({ ...ok, date: '2025-12-15' }), ''); // 366 days back
  assert.match(holidayProblem({ ...ok, date: '2025-12-14' }), /year/i);
  assert.equal(holidayProblem({ ...ok, date: '2028-12-16' }), ''); // 731 days ahead
  assert.match(holidayProblem({ ...ok, date: '2028-12-17' }), /year/i);
});

test('HF-05 isOffDay: a Sunday or a listed holiday, nothing else', () => {
  const hol = new Set(['2026-12-25']);
  assert.equal(isOffDay('2026-12-20', hol), true); // Sunday
  assert.equal(isOffDay('2026-12-25', hol), true); // Friday holiday
  assert.equal(isOffDay('2026-12-24', hol), false);
  assert.equal(isOffDay('2026-12-24', new Set()), false);
  assert.equal(isOffDay('2026-12-20'), true); // no list given: Sundays still count
});

test('HF-06 holidayName gives the name for a holiday and nothing for any other day', () => {
  const names = new Map([['2026-12-25', 'Christmas']]);
  assert.equal(holidayName('2026-12-25', names), 'Christmas');
  assert.equal(holidayName('2026-12-24', names), '');
  assert.equal(holidayName('2026-12-25'), '');
});

test('HF-07 the grid paints a holiday column like a Sunday, and only when the list is given', () => {
  const codes = [{ code: 'P', label: 'Present', present_value: 1 }];
  const people = [{ emp_code: 'E1', full_name: 'Asha', records: [] }];
  const style = (g, day) => g.head[5 + day].s; // six fixed columns, then day 1
  const plain = buildGrid({ ym: '2026-12', people, codes });
  assert.equal(style(plain, 25), 'head');
  assert.equal(style(plain, 20), 'sun');
  const g = buildGrid({ ym: '2026-12', people, codes, holidays: new Set(['2026-12-25']) });
  assert.equal(style(g, 25), 'sun');
  assert.equal(style(g, 24), 'head');
  assert.equal(style(g, 20), 'sun');
  assert.equal(style(g, 1), 'head');
});


test('HO-20 deleting a holiday for today or a past day (not a Sunday) warns that it undoes the holiday; a future day or a Sunday does not', async () => {
  const { deleteWarning } = await import('../js/holidays-rules.js');
  assert.match(deleteWarning('2026-12-16', '2026-12-16'), /undoes it.*holiday-work requests are closed/);
  assert.match(deleteWarning('2026-12-14', '2026-12-16'), /undoes it/);
  assert.equal(deleteWarning('2026-12-25', '2026-12-16'), '');
  assert.equal(deleteWarning('2026-12-13', '2026-12-16'), '', '2026-12-13 is a Sunday');
});
