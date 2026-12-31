// Spec R3: the one late rule in js/hours.js. 'late' (after start + grace, before start + 60 min) every 3rd day of a month costs half a day;
// 'hour' (start + 60 min to 6:29 PM) costs half a day each and does not count toward the 3.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { lateKind, lateCuts, isLate, setWorkRules, RULES } from '../js/hours.js';

const at = (day, hm) => `${day}T${hm}:00+05:30`;
const row = (day, hm = '09:30') => ({ att_date: day, check_in: at(day, hm) });
const days = (month, list, hm = '09:30') => list.map((d) => row(`${month}-${String(d).padStart(2, '0')}`, hm)); // Dec 2026: the 1st is a Tuesday
beforeEach(() => setWorkRules([]));

test('LC-01 the minutes: 9:15 on time, 9:16 and 9:59 late, 10:00 and 6:29 PM one hour late, 6:30 PM overtime', () => {
  const kind = (hm) => lateKind(at('2026-12-16', hm));
  assert.deepEqual(['09:00', '09:15'].map(kind), [null, null]);
  assert.deepEqual(['09:16', '09:30', '09:59'].map(kind), ['late', 'late', 'late']);
  assert.deepEqual(['10:00', '10:01', '14:00', '18:29'].map(kind), ['hour', 'hour', 'hour', 'hour']);
  assert.equal(kind('18:30'), null, 'an ON from 6:30 PM is overtime');
  assert.equal(lateKind(null), null);
});

test('LC-02 isLate stays true for both kinds, so the "(late)" notes keep working', () => {
  assert.equal(isLate(at('2026-12-16', '09:30')), true);
  assert.equal(isLate(at('2026-12-16', '10:30')), true);
  assert.equal(isLate(at('2026-12-16', '09:15')), false);
});

test('LC-03 every 3rd late day is half a day: 2 lates 0, 3 lates 0.5, 5 lates 0.5, 6 lates 1', () => {
  const cut = (n) => lateCuts(days('2026-12', [1, 2, 3, 4, 5, 8, 9, 10, 11].slice(0, n))).cut;
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(cut), [0, 0, 0, 0.5, 0.5, 0.5, 1, 1, 1, 1.5]);
  const r = lateCuts(days('2026-12', [1, 2, 3, 4, 5, 8]));
  assert.deepEqual([r.late, r.hour], [6, 0]);
  assert.deepEqual([...r.byDate], [['2026-12-03', 'third'], ['2026-12-08', 'third']]);
});

test('LC-04 an hour-late day is half a day by itself and does not count toward the 3', () => {
  const rows = [...days('2026-12', [1, 2], '10:00'), ...days('2026-12', [3, 4], '09:30')];
  const r = lateCuts(rows);
  assert.deepEqual([r.late, r.hour, r.cut], [2, 2, 1], 'two hours (1 day) and only two lates (0)');
  assert.deepEqual([...r.byDate], [['2026-12-01', 'hour'], ['2026-12-02', 'hour']]);
  const third = lateCuts([...days('2026-12', [1], '10:00'), ...days('2026-12', [2, 3, 4], '09:30')]);
  assert.equal(third.cut, 1, 'one hour (0.5) and the 3rd late (0.5)');
  assert.equal(third.byDate.get('2026-12-04'), 'third');
});

test('LC-05 Sundays, company holidays and days marked HL or PERM are skipped (a skipped day does not count toward the 3)', () => {
  const rows = days('2026-12', [6, 7, 8, 9, 10, 11]); // 6 is a Sunday, 7 a holiday, 8 is HL, 9 is PERM
  const r = lateCuts(rows, { holidays: new Set(['2026-12-07']), marks: [{ att_date: '2026-12-08', status: 'HL' }, { att_date: '2026-12-09', status: 'PERM' }] });
  assert.deepEqual([r.late, r.cut], [2, 0]);
  assert.equal(lateCuts(days('2026-12', [6, 13, 20, 27], '10:30')).cut, 0, 'a Sunday is never one hour late either');
  assert.equal(lateCuts(days('2026-12', [10]), { marks: [{ att_date: '2026-12-10', status: 'P' }] }).late, 1, 'a P mark does not skip');
});

test('LC-06 the count starts again each calendar month, and December does not carry into January', () => {
  const rows = [...days('2026-12', [28, 29]), ...days('2027-01', [4, 5, 6, 7])];
  const r = lateCuts(rows);
  assert.deepEqual([r.late, r.cut], [6, 0.5], 'Dec 2 lates = 0; Jan 4 lates = one 3rd');
  assert.deepEqual([...r.byDate], [['2027-01-06', 'third']]);
  assert.equal(lateCuts(days('2026-12', [29, 30, 31])).cut, 0.5);
  assert.equal(lateCuts([...days('2026-12', [30, 31]), ...days('2027-01', [1])]).cut, 0, 'the 3rd in a row across the new year is not a 3rd');
});

test('LC-07 the order is by date, whatever order the rows come in', () => {
  const r = lateCuts(days('2026-12', [10, 2, 8, 1, 3]).reverse());
  assert.deepEqual([...r.byDate], [['2026-12-03', 'third']], 'the 3rd by date is Dec 3');
});

test('LC-08 each day uses its own rule: a mid-month change moves the line', () => {
  setWorkRules([{ effective_from: '2026-12-15', start_min: 10 * 60, grace_min: 10, full_min: 480, lunch_min: 60 }]);
  assert.equal(lateKind(at('2026-12-10', '09:30')), 'late', 'before the change: start 9:00');
  assert.equal(lateKind(at('2026-12-16', '09:30')), null, 'after: start 10:00, 9:30 is early');
  assert.equal(lateKind(at('2026-12-16', '10:10')), null);
  assert.equal(lateKind(at('2026-12-16', '10:11')), 'late');
  assert.equal(lateKind(at('2026-12-16', '10:59')), 'late');
  assert.equal(lateKind(at('2026-12-16', '11:00')), 'hour');
  const r = lateCuts([row('2026-12-10', '09:30'), row('2026-12-11', '09:30'), row('2026-12-16', '09:30'), row('2026-12-17', '10:11'), row('2026-12-18', '11:00')]);
  assert.deepEqual([r.late, r.hour, r.cut], [3, 1, 1], 'three lates (0.5) and one hour (0.5)');
  assert.equal(r.byDate.get('2026-12-17'), 'third');
});

test('LC-09 rows without a check-in are ignored; nothing in gives nothing out', () => {
  assert.deepEqual(lateCuts([]), { late: 0, hour: 0, cut: 0, byDate: new Map() });
  assert.equal(lateCuts([{ att_date: '2026-12-10', check_in: null }]).late, 0);
  assert.equal(RULES.startMin, 540);
});
