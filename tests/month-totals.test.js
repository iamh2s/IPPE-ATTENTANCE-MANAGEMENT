// Slice C: hours worked and late days in the monthly grid (HR report, xlsx and CSV). Pure: no DOM, no network.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildGrid, workTotals } from '../js/grid.js';
import { toCsv } from '../js/report.js';

const codes = [{ code: 'P', label: 'Present', present_value: 1 }];
// India time is UTC+5:30, so 09:15:00 IST is 03:45:00Z and 09:16:00 IST is 03:46:00Z.
const ist = (day, hhmm) => `2026-11-${day}T${hhmm}+05:30`;

const asha = {
  emp_code: 'E1', full_name: 'Asha', department: 'Ops', doj: null, phone: null,
  records: [{ att_date: '2026-11-02', status: 'P' }, { att_date: '2026-11-03', status: 'P' }, { att_date: '2026-11-04', status: 'P' }],
  checkins: [
    // 9:00 to 18:00 with no lunch taken: 9 h.
    { employee_id: 'e1', att_date: '2026-11-02', check_in: ist('02', '09:00:00'), check_out: ist('02', '18:00:00') },
    // 9:15:00 is on time; 9:15 to 18:15 less a 60 min lunch: 8 h.
    { employee_id: 'e1', att_date: '2026-11-03', check_in: ist('03', '09:15:00'), lunch_start: ist('03', '13:00:00'), lunch_end: ist('03', '14:00:00'), check_out: ist('03', '18:15:00') },
    // 9:16:00 is late; no check-out, so no hours.
    { employee_id: 'e1', att_date: '2026-11-04', check_in: ist('04', '09:16:00') },
  ],
};
const nobody = {
  emp_code: 'E2', full_name: 'No Check-ins', department: null, doj: null, phone: null,
  records: [{ att_date: '2026-11-02', status: 'P' }], checkins: [],
};

describe('workTotals', () => {
  test('sums net hours with lunch taken off, skips days with no check-out, counts late check-ins', () => {
    assert.deepEqual(workTotals(asha.checkins), { hours: 17, late: 1 });
  });

  test('a day with no check-out counts no hours, but its late check-in still counts as late', () => {
    assert.deepEqual(workTotals([{ check_in: ist('04', '09:16:00') }]), { hours: 0, late: 1 });
  });

  test('a check-in at 9:15:00 is on time', () => {
    assert.deepEqual(workTotals([{ check_in: ist('03', '09:15:00'), check_out: ist('03', '10:00:00') }]), { hours: 0.75, late: 0 });
  });

  test('a check-in at 9:15:59 is on time; 9:16:00 is the first late minute', () => {
    assert.deepEqual(workTotals([{ check_in: ist('03', '09:15:59') }]), { hours: 0, late: 0 });
    assert.deepEqual(workTotals([{ check_in: ist('03', '09:16:00') }]), { hours: 0, late: 1 });
  });

  test('no check-ins gives zero hours and zero late days', () => {
    assert.deepEqual(workTotals([]), { hours: 0, late: 0 });
  });
});

describe('buildGrid with month totals', () => {
  const g = buildGrid({ ym: '2026-11', codes, people: [asha, nobody] });
  const at = (r, label) => g.rows[r][g.head.findIndex((h) => h.v === label)].v;

  test('adds Hours worked and Late days after Days marked, before any balance or notes', () => {
    const labels = g.head.map((h) => h.v);
    assert.deepEqual(labels.slice(-4), ['Present days', 'Days marked', 'Hours worked', 'Late days']);
  });

  test('per-employee totals; an employee with no check-ins shows zero', () => {
    assert.equal(at(0, 'Hours worked'), 17);
    assert.equal(at(0, 'Late days'), 1);
    assert.equal(at(1, 'Hours worked'), 0);
    assert.equal(at(1, 'Late days'), 0);
  });

  test('hours are numbers in the grid, so the spreadsheet keeps them numeric', () => {
    assert.equal(typeof at(0, 'Hours worked'), 'number');
  });

  test('the CSV carries the same two columns', () => {
    const lines = toCsv(g.csv, g.columns).split('\r\n');
    assert.match(lines[0], /,Present days,Days marked,Hours worked,Late days,Month$/);
    assert.match(lines[1], /,3,3,17,1,2026-11$/);
  });

  test('no totals columns when no person has check-ins data (existing exports unchanged)', () => {
    const plain = buildGrid({ ym: '2026-11', codes, people: [{ ...asha, checkins: undefined }] });
    assert.ok(!plain.head.some((h) => h.v === 'Hours worked' || h.v === 'Late days'));
  });
});
