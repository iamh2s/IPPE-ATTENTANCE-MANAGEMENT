// Slice G, leave: the pure rules (js/leave-rules.js). The server checks everything again; these only save a round trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEAVE_CODES, leaveDays, leaveProblem, leaveRange, leaveText, leaveResultText } from '../js/leave-rules.js';
import { statusLabel } from '../js/corrections.js';

const TODAY = '2026-12-16'; // a Wednesday
const ok = { code: 'CL', from: '2026-12-17', to: '2026-12-18', reason: 'Family function', today: TODAY, holidays: new Set() };

test('LV-01 the five leave codes, the same as the server', () => {
  assert.deepEqual(LEAVE_CODES, ['CL', 'SL', 'EL', 'HL', 'LOP', 'CO']);
});

test('LV-02 leaveDays counts working days only: Sundays and holidays are free, HL counts half', () => {
  assert.equal(leaveDays('2026-12-17', '2026-12-18', 'CL'), 2); // Thu, Fri
  assert.equal(leaveDays('2026-12-18', '2026-12-21', 'CL'), 3); // Fri, Sat, (Sun is off), Mon: Saturday is a working day
  assert.equal(leaveDays('2026-12-19', '2026-12-21', 'SL'), 2); // Sat, Sun (off), Mon
  assert.equal(leaveDays('2026-12-24', '2026-12-26', 'CL', new Set(['2026-12-25'])), 2); // the holiday does not count
  assert.equal(leaveDays('2026-12-17', '2026-12-17', 'HL'), 0.5);
  assert.equal(leaveDays('2026-12-20', '2026-12-20', 'CL'), 0); // a Sunday only
});

test('LV-03 a good request has no problem', () => {
  assert.equal(leaveProblem(ok), '');
  assert.equal(leaveProblem({ ...ok, code: 'HL', to: ok.from }), '');
});

test('LV-04 the code must be one of the five', () => {
  assert.match(leaveProblem({ ...ok, code: '' }), /type/i);
  assert.match(leaveProblem({ ...ok, code: 'P' }), /type/i);
});

test('LV-05 dates: real days, the last one not before the first, the first at most 7 days back, the last at most 90 ahead, at most 31 days long', () => {
  assert.match(leaveProblem({ ...ok, from: '' }), /first day/i);
  assert.match(leaveProblem({ ...ok, to: '2026-02-30' }), /last day/i);
  assert.match(leaveProblem({ ...ok, to: '2026-12-16' }), /before/i);
  assert.equal(leaveProblem({ ...ok, from: '2026-12-09', to: '2026-12-09' }), ''); // 7 days back
  assert.match(leaveProblem({ ...ok, from: '2026-12-08', to: '2026-12-09' }), /7 days/);
  assert.equal(leaveProblem({ ...ok, from: '2027-03-16', to: '2027-03-16' }), ''); // 90 ahead
  assert.match(leaveProblem({ ...ok, from: '2027-03-16', to: '2027-03-17' }), /90 days/);
  assert.equal(leaveProblem({ ...ok, from: '2027-01-02', to: '2027-02-01' }), ''); // 31 calendar days, inside one year
  assert.match(leaveProblem({ ...ok, from: '2027-01-02', to: '2027-02-02' }), /31 days/);
});

test('LV-06 half-day leave is one day; a range of only off days has nothing to ask for', () => {
  assert.match(leaveProblem({ ...ok, code: 'HL' }), /one day/i);
  assert.match(leaveProblem({ ...ok, from: '2026-12-20', to: '2026-12-20' }), /working day/i);
  assert.match(leaveProblem({ ...ok, from: '2026-12-25', to: '2026-12-25', holidays: new Set(['2026-12-25']) }), /working day/i);
});

test('LV-07 the reason: needed, at most 300 characters, plain text', () => {
  assert.match(leaveProblem({ ...ok, reason: '  ' }), /reason/i);
  assert.equal(leaveProblem({ ...ok, reason: 'x'.repeat(300) }), '');
  assert.match(leaveProblem({ ...ok, reason: 'x'.repeat(301) }), /300/);
  for (const bad of ['a\nb', 'a\tb', 'a​b', 'a‮b', 'a﻿b']) assert.match(leaveProblem({ ...ok, reason: bad }), /plain text/i, JSON.stringify(bad));
});

test('LV-08 the problem order is the order of the form: type, dates, reason', () => {
  assert.match(leaveProblem({ ...ok, code: '', from: '', reason: '' }), /type/i);
  assert.match(leaveProblem({ ...ok, from: '', reason: '' }), /first day/i);
});

test('LV-09 texts: a range, a request line, and what an approval did', () => {
  assert.equal(leaveRange('2026-12-17', '2026-12-17'), '17 Dec 2026');
  assert.equal(leaveRange('2026-12-17', '2026-12-19'), '17 Dec 2026 to 19 Dec 2026');
  const r = { code: 'CL', from_date: '2026-12-17', to_date: '2026-12-19', days: 3 };
  assert.equal(leaveText(r, new Map([['CL', { label: 'Casual leave' }]])), 'Casual leave, 3 days');
  assert.equal(leaveText({ ...r, code: 'HL', days: 0.5 }, new Map()), 'HL, 0.5 day');
  assert.equal(leaveText({ ...r, days: 1 }, new Map()), 'CL, 1 day');
  assert.equal(leaveResultText({ written: 2, skipped: [] }), 'Marked 2 days.');
  assert.equal(leaveResultText({ written: 1, skipped: [{ date: '2026-12-20', why: 'off_day' }] }), 'Marked 1 day. Skipped 1: Sunday or holiday.');
  assert.equal(leaveResultText({ written: 0, skipped: [{ date: '2026-12-17', why: 'marked' }, { date: '2026-12-20', why: 'off_day' }] }), 'Marked 0 days. Skipped 2: already marked, Sunday or holiday.');
});

test('LV-10 a cancelled request has a label', () => {
  assert.equal(statusLabel('cancelled'), 'Cancelled');
});

test('LV-20 leave cannot run into the next year: said before sending, and the server\'s refusal of such dates says the same', async () => {
  const { YEAR_TEXT, refusalYear } = await import('../js/leave-rules.js');
  assert.equal(YEAR_TEXT, "Leave can't run into the next year. Ask for two leaves: one up to 31 Dec, one from 1 Jan.");
  assert.equal(leaveProblem({ ...ok, from: '2026-12-31', to: '2027-01-01' }), YEAR_TEXT);
  assert.equal(leaveProblem({ ...ok, from: '2026-12-30', to: '2026-12-31' }), '', 'inside one year is fine');
  assert.equal(refusalYear('2026-12-31', '2027-01-01'), true);
  assert.equal(refusalYear('2026-12-17', '2026-12-18'), false);
});
