import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lateReport } from '../js/late-rules.js';
import { setWorkRules } from '../js/hours.js';

// India is UTC+5:30, so an offset-stamped string is the India clock time.
const at = (day, hm) => `${day}T${hm}:00+05:30`;
const P = (id, supervisor_id = null) => ({ id, emp_code: id.toUpperCase(), full_name: `Name ${id}`, supervisor_id, active: true });

test('late days count check-ins after the grace time; absences count the A marks', () => {
  setWorkRules([]);
  const people = [P('e1'), P('e2')];
  const attendance = [
    { employee_id: 'e1', att_date: '2026-12-01', status: 'A' },
    { employee_id: 'e1', att_date: '2026-12-02', status: 'A' },
    { employee_id: 'e1', att_date: '2026-12-03', status: 'P' },
    { employee_id: 'e2', att_date: '2026-12-01', status: 'CL' },
  ];
  const checkins = [
    { employee_id: 'e1', att_date: '2026-12-01', check_in: at('2026-12-01', '09:30') },
    { employee_id: 'e1', att_date: '2026-12-02', check_in: at('2026-12-02', '09:15') },
    { employee_id: 'e1', att_date: '2026-12-03', check_in: at('2026-12-03', '09:16') },
  ];
  const { rows } = lateReport({ people, attendance, checkins });
  assert.deepEqual(rows.map((r) => [r.id, r.late, r.absent]), [['e1', 2, 2], ['e2', 0, 0]]);
});

test('teams are the supervisor; a person with no supervisor is in the blank team, and team totals add up', () => {
  setWorkRules([]);
  const people = [P('s1'), P('e1', 's1'), P('e2', 's1'), P('e3')];
  const attendance = [{ employee_id: 'e1', att_date: '2026-12-01', status: 'A' }, { employee_id: 'e2', att_date: '2026-12-01', status: 'A' }];
  const checkins = [{ employee_id: 'e2', att_date: '2026-12-01', check_in: at('2026-12-01', '10:00') }];
  const { teams } = lateReport({ people, attendance, checkins });
  const byTeam = Object.fromEntries(teams.map((t) => [t.team, t]));
  assert.deepEqual(byTeam.s1, { team: 's1', people: 2, late: 0, hourLate: 1, absent: 2 }, '10:00 is one hour late, counted apart');
  assert.deepEqual(byTeam[''], { team: '', people: 2, late: 0, hourLate: 0, absent: 0 });
});

test('a day with a late check-in and no check-out still counts late; the rule of that day decides', () => {
  setWorkRules([{ effective_from: '2027-01-04', start_min: 600, grace_min: 15, full_min: 540, lunch_min: 45 }]);
  const checkins = [
    { employee_id: 'e1', att_date: '2027-01-02', check_in: at('2027-01-02', '09:16') },
    { employee_id: 'e1', att_date: '2027-01-04', check_in: at('2027-01-04', '09:30') },
    { employee_id: 'e1', att_date: '2027-01-05', check_in: at('2027-01-05', '10:16') },
  ];
  const { rows } = lateReport({ people: [P('e1')], attendance: [], checkins });
  assert.equal(rows[0].late, 2, '2 Jan late under 9:00 start; 4 Jan on time under 10:00 start; 5 Jan late');
  setWorkRules([]);
});

test('LR-R3 the same late rule as the payroll summary: working days only, lates and one-hour lates apart', () => {
  setWorkRules([]);
  const rows = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'].map((d) => ({ employee_id: 'e1', att_date: d, check_in: at(d, d === '2026-12-11' ? '10:05' : '09:30') }));
  const attendance = [{ employee_id: 'e1', att_date: '2026-12-08', status: 'HL' }, { employee_id: 'e1', att_date: '2026-12-09', status: 'PERM' }];
  const { rows: out } = lateReport({ people: [P('e1')], attendance, checkins: rows, holidays: new Set(['2026-12-07']) });
  assert.deepEqual([out[0].late, out[0].hourLate], [1, 1], 'Sunday 6, holiday 7, HL 8 and PERM 9 are skipped; 10 is late; 11 is an hour late');
});
