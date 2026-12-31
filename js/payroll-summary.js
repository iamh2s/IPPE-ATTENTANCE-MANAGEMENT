// Payroll summary (HR): one row per person for one month. Pure: no DOM, no network. Spec: docs/specs/J-payroll.md.
// Counts come from the month's attendance rows and check-in rows; the month runs from the 1st to the last day.
import { isSunday } from './report.js';
import { netMinutes, lateCuts, overtimeMinutes } from './hours.js';
import { FREE_PERMISSIONS } from './extra-rules.js';

const r2 = (x) => Math.round(x * 100) / 100;

// Rows of one list, grouped by employee id.
const group = (list) => {
  const m = new Map();
  for (const r of list) {
    if (!m.has(r.employee_id)) m.set(r.employee_id, []);
    m.get(r.employee_id).push(r);
  }
  return m;
};

// people: profiles. attendance: get_attendance rows. checkins: get_checkins rows. codes: status_codes rows.
// holidays: a Set of 'YYYY-MM-DD' (the holiday list). Returns one row per person, in the order of people.
export function payrollRows({ people, attendance, checkins, codes, holidays = new Set() }) {
  const worth = new Map(codes.map((c) => [c.code, Number(c.present_value) || 0]));
  const compCode = new Set(codes.filter((c) => c.is_comp_off).map((c) => c.code));
  const att = group(attendance);
  const chk = group(checkins);

  return people.map((p) => {
    const recs = att.get(p.id) ?? [];
    const cks = chk.get(p.id) ?? [];
    // P, OD, WFH are present days; HL is half a day; CL, SL, PERM, LOP, HOL are one day each; A is absent.
    const n = { P: 0, OD: 0, WFH: 0, A: 0, HL: 0, CL: 0, SL: 0, PERM: 0, LOP: 0, HOL: 0 };
    let other = 0; // codes the app does not list here (a code HR added); kept so the row still adds up
    let sundays = 0;
    let holidaysWorked = 0;
    let compUsed = 0;
    for (const r of recs) {
      if (Object.hasOwn(n, r.status)) n[r.status]++;
      else if (compCode.has(r.status)) compUsed++;
      else other++;
      const worked = (worth.get(r.status) ?? 0) > 0;
      if (worked && isSunday(r.att_date)) sundays++;
      else if (worked && holidays.has(r.att_date)) holidaysWorked++;
    }
    const minutes = cks.reduce((m, r) => m + (netMinutes(r) ?? 0), 0);
    const overtime = cks.reduce((m, r) => m + overtimeMinutes(netMinutes(r), r), 0);
    const compEarned = sundays + holidaysWorked;
    const lates = lateCuts(cks, { marks: recs, holidays }); // the one late rule (hours.js): working days only, every 3rd late and every hour-late day is half a day
    const permDeducted = 0.5 * Math.max(0, n.PERM - FREE_PERMISSIONS); // the 3rd and later permission of the month cost half a day (same as History)
    return {
      id: p.id,
      emp_code: p.emp_code,
      full_name: p.full_name,
      department: p.department ?? '',
      present: n.P + n.OD + n.WFH,
      absent: n.A,
      CL: n.CL,
      SL: n.SL,
      HL: n.HL * 0.5,
      PERM: n.PERM,
      permDeducted,
      LOP: n.LOP,
      HOL: n.HOL,
      other,
      sundays,
      holidaysWorked,
      compEarned,
      compUsed,
      compBalance: compEarned - compUsed,
      late: lates.late,
      hourLate: lates.hour,
      lateCut: lates.cut,
      totalDeducted: permDeducted + lates.cut,
      hours: r2(minutes / 60),
      overtime: r2(overtime / 60),
    };
  });
}
