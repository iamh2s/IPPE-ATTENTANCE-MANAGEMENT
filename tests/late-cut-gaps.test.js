// Spec R3 gaps the mutation pass found in the late rule (js/hours.js lateKind and lateCuts) and its callers. The tester's file; the main tests are tests/late-cut.test.js.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lateKind, lateCuts, setWorkRules } from '../js/hours.js';
import { historyRows, lateCutDays } from '../js/history-rules.js';

const row = (day, hm = '09:30') => ({ att_date: day, check_in: `${day}T${hm}:00+05:30` });
beforeEach(() => setWorkRules([]));

test('LG-01 the clock minute counts, not the seconds (UTC strings, India = UTC + 5:30): 9:15:59 on time, 9:16:00 and 9:59:59 late, 10:00:00 and 6:29:59 PM 1 h late, 6:30:00 PM overtime', () => {
  const k = (utc) => lateKind(`2026-12-16T${utc}Z`);
  assert.deepEqual(['03:45:00', '03:45:59'].map(k), [null, null]);
  assert.deepEqual(['03:46:00', '04:29:59'].map(k), ['late', 'late']);
  assert.deepEqual(['04:30:00', '12:59:59'].map(k), ['hour', 'hour']);
  assert.equal(k('13:00:00'), null);
});

test('LG-02 the count restarts every calendar month, also inside one year: Oct to Nov, Nov to Dec, Jan to Feb', () => {
  const lates = (...days) => lateCuts(days.map((d) => row(d))); // none of these days is a Sunday
  assert.equal(lates('2026-10-29', '2026-10-30', '2026-11-02').cut, 0, '2 in Oct + 1 in Nov');
  assert.equal(lates('2026-11-27', '2026-11-30', '2026-12-01').cut, 0, '2 in Nov + 1 in Dec');
  assert.equal(lates('2027-01-28', '2027-01-29', '2027-02-01').cut, 0, '2 in Jan + 1 in Feb');
  const both = lates('2026-11-24', '2026-11-25', '2026-11-26', '2026-12-01', '2026-12-02', '2026-12-03');
  assert.deepEqual([...both.byDate], [['2026-11-26', 'third'], ['2026-12-03', 'third']], 'each month has its own 3rd');
});

test('LG-03 a skipped day costs nothing in any way: one hour late on a Sunday, holiday, HL or PERM day adds nothing; HL alone and PERM alone each skip', () => {
  const opt = { holidays: new Set(['2026-12-07']), marks: [{ att_date: '2026-12-08', status: 'HL' }, { att_date: '2026-12-09', status: 'PERM' }] };
  for (const d of ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09']) {
    const r = lateCuts([row(d, '10:30')], opt);
    assert.deepEqual([r.late, r.hour, r.cut, r.byDate.size], [0, 0, 0, 0], d);
  }
  for (const status of ['HL', 'PERM']) assert.equal(lateCuts([row('2026-12-10')], { marks: [{ att_date: '2026-12-10', status }] }).late, 0, status);
});

// ---- History: the same skips through lateCutDays ----
const TODAY = '2026-12-17';
const eve = { id: 'e1', full_name: 'Eve One', emp_code: 'E1', department: 'Site', worker_type: 'staff', doj: '2026-12-10', date_of_leaving: null };
const lateDay = (date, extra = {}) => ({ employee_id: 'e1', att_date: date, status: 'P', note: null, auto: false, marked_by_name: 'Sam', check_in: `${date}T04:00:00Z`, lunch_start: null, lunch_end: null, check_out: `${date}T12:00:00Z`, auto_out: false, perm_from: null, perm_to: null, ...extra }); // 9:30 AM

test('LG-04 History skips a company holiday and a permission day even when they would be the 3rd late', () => {
  const holidays = new Set(['2026-12-14']);
  const cuts = (permDay) => lateCutDays(historyRows({ people: [eve], days: [lateDay('2026-12-10'), lateDay('2026-12-11'), lateDay('2026-12-14'), permDay, lateDay('2026-12-16')], from: '2026-12-01', to: TODAY, today: TODAY, holidays }));
  const third = [['e1|2026-12-16', 'third']]; // lates on 10, 11 and 16: the 14th (holiday) and the 15th (permission) do not count
  assert.deepEqual([...cuts(lateDay('2026-12-15', { perm_from: '10:00', perm_to: '11:00' }))], third, 'a part-day permission');
  assert.deepEqual([...cuts(lateDay('2026-12-15', { status: 'PERM' }))], third, 'a day marked PERM');
});

// ---- The Late report screen has no page test, so its wiring is read from the source ----
test('LG-05 the Late report passes the holiday list to the rule, and its screen tables and Excel file have Late, 1 h late and Absences', () => {
  const src = readFileSync(new URL('../js/late.js', import.meta.url), 'utf8');
  assert.match(src, /lateReport\(\{[^}]*holidays: state\.holidays/, 'the holiday list reaches lateReport');
  assert.match(src, /head = \['Employee Code', 'Employee Name', 'Team', 'Late', '1 h late', 'Absences'\]/, 'Excel header');
  assert.match(src, /\{ v: r\.late, s: 'mid' \},\s*\{ v: r\.hourLate, s: 'mid' \},\s*\{ v: r\.absent, s: 'mid' \}/, 'Excel cells in the header order');
  assert.equal((src.match(/'1 h late'/g) ?? []).length, 3, 'the team table, the person table and the Excel header');
  assert.doesNotMatch(src, /'Late days'/);
});
