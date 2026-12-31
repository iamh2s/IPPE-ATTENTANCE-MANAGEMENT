// Slice Q, attendance history: the pure rules in js/history-rules.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presetRange, twelveMonthsFrom, chunks, lateMinutes, historyRows, monthSummary, filterRows, dayFraction, lateCutDays, cutText } from '../js/history-rules.js';

const TODAY = '2026-12-17'; // a Thursday
const eve = { id: 'e1', full_name: 'Eve One', emp_code: 'E1', department: 'Site', worker_type: 'staff', doj: '2026-12-10', date_of_leaving: null };
const day = (o) => ({ employee_id: 'e1', att_date: '2026-12-15', status: 'P', note: null, auto: false, marked_by_name: 'Sam', check_in: '2026-12-15T03:30:00Z', lunch_start: '2026-12-15T07:30:00Z', lunch_end: '2026-12-15T08:15:00Z', check_out: '2026-12-15T12:30:00Z', auto_out: false, perm_from: null, perm_to: null, ...o });

test('HR-01 ranges: this month so far, last month, this year so far, all time from the joining date; never past today', () => {
  assert.deepEqual(presetRange('month', TODAY), ['2026-12-01', TODAY]);
  assert.deepEqual(presetRange('last', TODAY), ['2026-11-01', '2026-11-30']);
  assert.deepEqual(presetRange('last', '2027-01-09'), ['2026-12-01', '2026-12-31']);
  assert.deepEqual(presetRange('year', TODAY), ['2026-01-01', TODAY]);
  assert.deepEqual(presetRange('all', TODAY, '2024-08-01'), ['2024-08-01', TODAY]);
  assert.deepEqual(presetRange('all', TODAY), ['2020-01-01', TODAY]);
});

test('HR-02 chunks: calendar months for everyone (31 days at most), 366-day pieces for one person', () => {
  assert.deepEqual(chunks('2026-10-20', '2026-12-05', 'month'), [['2026-10-20', '2026-10-31'], ['2026-11-01', '2026-11-30'], ['2026-12-01', '2026-12-05']]);
  assert.deepEqual(chunks('2026-12-01', '2026-12-17', 'month'), [['2026-12-01', '2026-12-17']]);
  const y = chunks('2020-01-01', '2026-12-17', 'year');
  assert.equal(y[0][0], '2020-01-01');
  assert.ok(y.every(([a, b]) => (Date.parse(b) - Date.parse(a)) / 864e5 <= 365));
  assert.equal(y.at(-1)[1], '2026-12-17');
  assert.equal(y.length, 7);
});

test('HR-03 late minutes count from the start time, only on a late check-in (after start + grace)', () => {
  assert.equal(lateMinutes('2026-12-15T03:30:00Z'), 0); // 9:00 AM
  assert.equal(lateMinutes('2026-12-15T03:45:00Z'), 0); // 9:15, inside the grace
  assert.equal(lateMinutes('2026-12-15T04:00:00Z'), 30); // 9:30
  assert.equal(lateMinutes(null), 0);
});

test('HR-04 one row per day from the joining date to today, newest first, "-" days included; before joining and after leaving are left out', () => {
  const rows = historyRows({ people: [eve], days: [day()], from: '2026-12-01', to: TODAY, today: TODAY });
  assert.equal(rows.length, 8); // 10 Dec .. 17 Dec
  assert.equal(rows[0].date, TODAY);
  assert.equal(rows.at(-1).date, '2026-12-10');
  const r = rows.find((x) => x.date === '2026-12-15');
  assert.deepEqual([r.status, r.checkIn, r.checkOut, r.net, r.lateMin, r.recorded], ['P', '9:00 AM', '6:00 PM', 495, 0, true]);
  assert.equal(rows.find((x) => x.date === '2026-12-16').recorded, false);
  const left = historyRows({ people: [{ ...eve, date_of_leaving: '2026-12-12' }], days: [], from: '2026-12-01', to: TODAY, today: TODAY });
  assert.deepEqual([left[0].date, left.at(-1).date], ['2026-12-12', '2026-12-10']);
  assert.equal(historyRows({ people: [eve], days: [], from: '2026-12-18', to: '2026-12-30', today: TODAY }).length, 0); // the future is not listed
});

test('HR-05 a permission shows as 12-hour from and to; an automatic mark and an automatic check-out are kept', () => {
  const rows = historyRows({ people: [eve], days: [day({ perm_from: '10:00', perm_to: '11:30', auto: true, auto_out: true, status: 'A' })], from: '2026-12-15', to: '2026-12-15', today: TODAY });
  assert.equal(rows[0].perm, '10:00 AM to 11:30 AM');
  assert.deepEqual([rows[0].auto, rows[0].autoOut], [true, true]);
});

test('HR-06 monthly summary: present, leave, absent, permissions, late days, hours; deducted = absent + LOP + half a day per permission over 2', () => {
  const codeOf = new Map([['CL', { present_value: 0.5 }], ['HL', { present_value: 0.5 }], ['LOP', { present_value: 0 }]]);
  const mk = (date, status, extra = {}) => day({ att_date: date, status, check_in: `${date}T03:30:00Z`, lunch_start: null, lunch_end: null, check_out: `${date}T11:30:00Z`, ...extra });
  const days = [
    mk('2026-12-10', 'P'), mk('2026-12-11', 'P', { check_in: '2026-12-11T04:00:00Z' }), // 9:30 AM: late
    mk('2026-12-14', 'A', { check_in: null, check_out: null }), mk('2026-12-15', 'CL', { check_in: null, check_out: null }), mk('2026-12-16', 'LOP', { check_in: null, check_out: null }),
    mk('2026-12-17', 'P', { perm_from: '10:00', perm_to: '11:00' }), mk('2026-12-12', 'P', { perm_from: '10:00', perm_to: '11:00' }), mk('2026-12-13', 'P', { perm_from: '10:00', perm_to: '11:00' }),
  ];
  const rows = historyRows({ people: [eve], days, from: '2026-12-01', to: TODAY, today: TODAY });
  const { months, totals } = monthSummary(rows, codeOf);
  assert.equal(months.length, 1);
  const m = months[0];
  assert.deepEqual([m.ym, m.present, m.leave, m.absent, m.perm, m.late], ['2026-12', 5, 2, 1, 3, 1]);
  assert.equal(m.deducted, 1 + 1 + 0.5);
  assert.equal(m.minutes, 4 * 480 + 450); // four days 9:00 AM to 5:00 PM, one (the late one) 9:30 AM to 5:00 PM, no lunch
  assert.equal(totals[0].ym, 'Total');
  assert.equal(totals[0].present, 5);
});

test('HR-07 filters: text on name or code, department, worker type, status, and "-" for days with no record', () => {
  const rows = historyRows({ people: [eve, { ...eve, id: 'e2', full_name: 'Raj Two', emp_code: 'R2', department: 'Office', worker_type: 'labour' }], days: [day()], from: '2026-12-15', to: '2026-12-16', today: TODAY });
  assert.equal(filterRows(rows, { q: 'raj' }).length, 2);
  assert.equal(filterRows(rows, { q: 'e1' }).every((r) => r.id === 'e1'), true);
  assert.equal(filterRows(rows, { department: 'Office' }).length, 2);
  assert.equal(filterRows(rows, { worker: 'labour' }).length, 2);
  assert.equal(filterRows(rows, { status: 'P' }).length, 1);
  assert.equal(filterRows(rows, { status: '-' }).length, 3);
});

test('HR-08 Excel time values are fractions of a day in India time', () => {
  assert.equal(dayFraction('2026-12-15T03:30:00Z'), 9 / 24);
  assert.equal(dayFraction(null), '');
});

test('HR-09 an everyone download reads at most 12 calendar months, ending in the month of the last day', () => {
  assert.equal(twelveMonthsFrom('2026-12-17'), '2026-01-01');
  assert.equal(twelveMonthsFrom('2026-03-02'), '2025-04-01');
  assert.equal(chunks(twelveMonthsFrom('2026-03-02'), '2026-03-02', 'month').length, 12);
});

test('HR-12 late minutes are 0 on a Sunday or company holiday, so neither the row nor the month counts a late day there', () => {
  const late = (d) => day({ att_date: d, check_in: `${d}T04:30:00Z` }); // 10:00 AM, an hour after the start
  const rows = historyRows({ people: [eve], days: [late('2026-12-13'), late('2026-12-14'), late('2026-12-15')], from: '2026-12-10', to: TODAY, today: TODAY, holidays: new Set(['2026-12-14']) });
  const by = (d) => rows.find((x) => x.date === d).lateMin;
  assert.deepEqual([by('2026-12-13'), by('2026-12-14'), by('2026-12-15')], [0, 0, 60], 'a Sunday, a company holiday, a Tuesday');
});

test('HR-13 the one switch: first in, last out, the off time between them, and hours without it', () => {
  const oneDay = { ...day({}), lunch_start: null, lunch_end: null, check_out: '2026-12-15T12:30:00Z', away_secs: 5400 };
  const [r] = historyRows({ people: [eve], days: [oneDay], from: '2026-12-15', to: '2026-12-15', today: TODAY }).filter((x) => x.date === '2026-12-15');
  assert.deepEqual([r.checkIn, r.checkOut, r.awayMin, r.net], ['9:00 AM', '6:00 PM', 90, 450]);
  const [old] = historyRows({ people: [eve], days: [{ ...oneDay, away_secs: undefined }], from: '2026-12-15', to: '2026-12-15', today: TODAY });
  assert.equal(old.awayMin, 0, 'a day from before the switch has no off time');
});

test('HR-14 the months cut by a range are read whole, up to today, for the permission count', async () => {
  const { monthEdges } = await import('../js/history-rules.js');
  assert.deepEqual(monthEdges('2026-12-10', '2026-12-12', '2026-12-22'), [['2026-12-01', '2026-12-09'], ['2026-12-13', '2026-12-22']]);
  assert.deepEqual(monthEdges('2026-12-01', '2026-12-22', '2026-12-22'), [], 'a whole month so far needs nothing more');
  assert.deepEqual(monthEdges('2026-11-01', '2026-11-30', '2026-12-22'), []);
  assert.deepEqual(monthEdges('2026-11-15', '2026-12-05', '2026-12-22'), [['2026-11-01', '2026-11-14'], ['2026-12-06', '2026-12-22']]);
});

test('HR-15 the 3rd permission of a calendar month costs half a day however the dates cut the month', async () => {
  const { permCounts } = await import('../js/history-rules.js');
  const codeOf = new Map([['P', { present_value: 1 }]]);
  const mk = (date, extra = {}) => day({ att_date: date, status: 'P', check_in: `${date}T03:30:00Z`, check_out: `${date}T11:30:00Z`, ...extra });
  const perm = { perm_from: '10:00', perm_to: '11:00' };
  const eve = { id: 'e1', full_name: 'Eve One', emp_code: 'E1', department: 'Site', worker_type: 'staff', doj: '2020-01-01', date_of_leaving: null };
  // two permissions on 1-2 Dec, outside the range asked (from 10 Dec); one inside it
  const inRange = historyRows({ people: [eve], days: [mk('2026-12-10'), mk('2026-12-17', perm)], from: '2026-12-10', to: '2026-12-17', today: TODAY });
  const before = historyRows({ people: [eve], days: [mk('2026-12-01', perm), mk('2026-12-02', perm)], from: '2026-12-01', to: '2026-12-09', today: TODAY });
  assert.equal(monthSummary(inRange, codeOf).months[0].deducted, 0, 'on the dates alone: one permission, free');
  const counts = permCounts([...inRange, ...before]);
  assert.equal(counts.get('e1|2026-12'), 3);
  const m = monthSummary(inRange, codeOf, counts).months[0];
  assert.equal(m.perm, 1, 'the Permission column still counts the days shown');
  assert.equal(m.deducted, 0.5, 'but the deduction counts the whole month');
  assert.equal(monthSummary(inRange, codeOf, counts).totals[0].deducted, 0.5);
});

// ---------- Spec R3: the half-day cuts in History ----------
const lateDay = (date, utc = '04:00', extra = {}) => day({ att_date: date, status: 'P', check_in: `${date}T${utc}:00Z`, lunch_start: null, lunch_end: null, check_out: `${date}T12:00:00Z`, ...extra });

test('HR-R3a the 3rd late of the month and every one-hour-late day are 0.5 day deducted, with the words', () => {
  const days = [lateDay('2026-12-10'), lateDay('2026-12-11'), lateDay('2026-12-14'), lateDay('2026-12-15', '04:30'), lateDay('2026-12-16', '03:30')]; // 9:30, 9:30, 9:30, 10:00, 9:00
  const rows = historyRows({ people: [eve], days, from: '2026-12-01', to: TODAY, today: TODAY });
  const cuts = lateCutDays(rows);
  assert.deepEqual([...cuts], [['e1|2026-12-14', 'third'], ['e1|2026-12-15', 'hour']]);
  assert.equal(cutText('third'), '0.5 day deducted (3rd late)');
  assert.equal(cutText('hour'), '0.5 day deducted (1 hour late)');
  assert.equal(cutText(undefined), '');
});

test('HR-R3b Sunday, company holiday, HL and a permission day are skipped; the count is per person', () => {
  const days = [lateDay('2026-12-13'), lateDay('2026-12-14'), lateDay('2026-12-15', '04:00', { status: 'HL' }), lateDay('2026-12-16', '04:00', { perm_from: '10:00', perm_to: '11:00' }), lateDay('2026-12-17')];
  const rows = historyRows({ people: [eve], days, from: '2026-12-01', to: TODAY, today: TODAY, holidays: new Set(['2026-12-14']) });
  assert.equal(lateCutDays(rows).size, 0, 'Sun 13, holiday 14, HL 15 and perm 16 are skipped: only 17 is late');
  const other = { ...eve, id: 'e2', full_name: 'Raj Two' };
  const two = historyRows({ people: [eve, other], days: [lateDay('2026-12-10'), lateDay('2026-12-11'), { ...lateDay('2026-12-14'), employee_id: 'e2' }], from: '2026-12-01', to: TODAY, today: TODAY });
  assert.equal(lateCutDays(two).size, 0, 'two for one person and one for another is no 3rd');
});

test('HR-R3c the monthly summary adds the late cut to Days deducted', () => {
  const days = [lateDay('2026-12-10'), lateDay('2026-12-11'), lateDay('2026-12-14'), lateDay('2026-12-15', '04:30')];
  const rows = historyRows({ people: [eve], days, from: '2026-12-01', to: TODAY, today: TODAY });
  const codeOf = new Map();
  assert.equal(monthSummary(rows, codeOf).months[0].deducted, 0, 'without the cuts it is as before');
  const { months, totals } = monthSummary(rows, codeOf, new Map(), lateCutDays(rows));
  assert.equal(months[0].deducted, 1);
  assert.equal(totals[0].deducted, 1);
});
