// Late and absent counts per person and per team for one month. Pure: no DOM, no network.
// Late = a check-in that is late under that day's rule (hours.js). Absent = a day marked A. Team = the person's supervisor ('' = none).
import { isLate } from './hours.js';

const bump = (m, k, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

// people: profiles (active ones). attendance: get_attendance rows. checkins: get_checkins rows.
export function lateReport({ people, attendance, checkins }) {
  const absent = new Map();
  const late = new Map();
  for (const r of attendance) if (r.status === 'A') bump(absent, r.employee_id);
  for (const r of checkins) if (r.check_in && isLate(r.check_in)) bump(late, r.employee_id);

  const rows = people.map((p) => ({
    id: p.id,
    emp_code: p.emp_code,
    full_name: p.full_name,
    team: p.supervisor_id ?? '',
    late: late.get(p.id) ?? 0,
    absent: absent.get(p.id) ?? 0,
  }));
  const teams = new Map();
  for (const r of rows) {
    const t = teams.get(r.team) ?? { team: r.team, people: 0, late: 0, absent: 0 };
    t.people++;
    t.late += r.late;
    t.absent += r.absent;
    teams.set(r.team, t);
  }
  return { rows, teams: [...teams.values()] };
}
