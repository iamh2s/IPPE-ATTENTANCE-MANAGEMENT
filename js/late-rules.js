// Late and absent counts per person and per team for one month. Pure: no DOM, no network.
// Late = the one late rule (hours.js lateCuts, same as the payroll summary): working days only, 'late' and 'hour' (1 h late) counted apart.
// Absent = a day marked A. Team = the person's supervisor ('' = none).
import { lateCuts } from './hours.js';

const bump = (m, k, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const byPerson = (list) => {
  const m = new Map();
  for (const r of list) m.set(r.employee_id, [...(m.get(r.employee_id) ?? []), r]);
  return m;
};

// people: profiles (active ones). attendance: get_attendance rows. checkins: get_checkins rows. holidays: a Set of 'YYYY-MM-DD'.
export function lateReport({ people, attendance, checkins, holidays = new Set() }) {
  const absent = new Map();
  for (const r of attendance) if (r.status === 'A') bump(absent, r.employee_id);
  const marks = byPerson(attendance);
  const checks = byPerson(checkins);

  const rows = people.map((p) => {
    const c = lateCuts(checks.get(p.id) ?? [], { marks: marks.get(p.id) ?? [], holidays });
    return { id: p.id, emp_code: p.emp_code, full_name: p.full_name, team: p.supervisor_id ?? '', late: c.late, hourLate: c.hour, absent: absent.get(p.id) ?? 0 };
  });
  const teams = new Map();
  for (const r of rows) {
    const t = teams.get(r.team) ?? { team: r.team, people: 0, late: 0, hourLate: 0, absent: 0 };
    t.people++;
    t.late += r.late;
    t.hourLate += r.hourLate;
    t.absent += r.absent;
    teams.set(r.team, t);
  }
  return { rows, teams: [...teams.values()] };
}
