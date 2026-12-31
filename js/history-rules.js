// Attendance history (slice Q): turns get_history rows into one row per person per day, the per-month summary and the date ranges. Pure.
// The server returns only days that have a record; this fills the rest with "-" from the date of joining to today (or the date of leaving).
import { addDays, family, weekday, monthRange } from './dom.js';
import { awayMinutes, cutText, fmtTime, hm12, indiaDate, isLate, lateCuts, netMinutes, ruleOn, showTime } from './hours.js';
import { isOffDay } from './report.js';
import { FREE_PERMISSIONS } from './extra-rules.js';

const FALLBACK_START = '2020-01-01'; // all time for someone with no date of joining
const toMin = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const ym = (d) => d.slice(0, 7);

/** [from, to] for a range name: month (this month so far), last, year (this year so far), all (from the date of joining). The end is never in the future. */
export function presetRange(kind, today, doj) {
  if (kind === 'last') {
    const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
    return monthRange(m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`);
  }
  if (kind === 'year') return [`${today.slice(0, 4)}-01-01`, today];
  if (kind === 'all') return [doj ?? FALLBACK_START, today];
  return [`${ym(today)}-01`, today];
}

/** The first day of the month 11 months before `to`'s month: an everyone download reads at most these 12 calendar months. */
export function twelveMonthsFrom(to) {
  const t = Number(to.slice(0, 4)) * 12 + Number(to.slice(5, 7)) - 1 - 11;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-01`;
}

/** The calls needed to read a range: 'month' pieces follow the calendar months (at most 31 days each); 'year' pieces are at most 366 days. */
export function chunks(from, to, by) {
  const out = [];
  let a = from;
  while (a <= to) {
    const end = by === 'month' ? monthRange(ym(a))[1] : addDays(a, 365);
    const b = end < to ? end : to;
    out.push([a, b]);
    a = addDays(b, 1);
  }
  return out;
}

/** Minutes after the day's work start time; 0 when the check-in is not late (after start + grace). */
export function lateMinutes(checkIn) {
  if (!checkIn || !isLate(checkIn)) return 0;
  return toMin(fmtTime(checkIn)) - ruleOn(indiaDate(new Date(checkIn))).startMin;
}

/** One row per person per day, newest first within a person, people by name. Days before the date of joining, after the date of leaving or after today are left out. */
export function historyRows({ people, days, from, to, today, holidays = new Set() }) {
  const at = new Map(days.map((d) => [`${d.employee_id}|${d.att_date}`, d]));
  const rows = [];
  for (const p of [...people].sort((a, b) => a.full_name.localeCompare(b.full_name))) {
    const first = p.doj && p.doj > from ? p.doj : from;
    const last = [to, today, p.date_of_leaving].filter(Boolean).reduce((a, b) => (b < a ? b : a));
    for (let d = last; d >= first; d = addDays(d, -1)) {
      const r = at.get(`${p.id}|${d}`);
      const t = r && { check_in: r.check_in, lunch_start: r.lunch_start, lunch_end: r.lunch_end, check_out: r.check_out, away_secs: r.away_secs };
      const net = r ? netMinutes(t) : null;
      rows.push({
        id: p.id, name: p.full_name, code: p.emp_code ?? '', department: p.department ?? '', worker: p.worker_type ?? 'staff',
        date: d, day: weekday(d), off: isOffDay(d, holidays), recorded: !!r,
        status: r?.status ?? '', auto: !!r?.auto, note: r?.note ?? '', by: r?.marked_by_name ?? '',
        checkIn: r?.check_in ? showTime(r.check_in) : '', inLat: r?.in_lat ?? null, inLng: r?.in_lng ?? null, inAcc: r?.in_accuracy_m ?? null, // the saved check-in position: only HR receives it
        checkOut: r?.check_out ? showTime(r.check_out) : '',
        awayMin: awayMinutes(r), // time switched OFF between the first ON and the last OFF
        // for Excel: the clock time as a fraction of a day (a real time value)
        raw: { in: r?.check_in, out: r?.check_out },
        // lateMin is 0 on a Sunday or company holiday: nothing is late there
        net, lateMin: isOffDay(d, holidays) ? 0 : lateMinutes(r?.check_in), autoOut: !!r?.auto_out,
        perm: r?.perm_from ? `${hm12(r.perm_from)} to ${hm12(r.perm_to)}` : '',
      });
    }
  }
  return rows;
}

/** Fraction of a day for an India clock time, for an Excel time cell; '' when there is none. */
export const dayFraction = (iso) => (iso ? toMin(fmtTime(iso)) / 1440 : '');

const kindOf = (status, codeOf) => {
  if (status === 'P' || status === 'WFH' || status === 'OD') return 'present';
  if (status === 'A') return 'absent';
  if (status === 'PERM') return 'perm';
  if (status === 'LOP') return 'leave'; // unpaid leave: counted as leave, and deducted below
  if (!status) return '';
  const f = family(status, codeOf.get(status));
  return f === 'red' ? 'absent' : f === 'amber' || f === 'violet' || f === 'blue' ? 'leave' : '';
};

/** The ranges to read so the months at the edges of from..to are whole (up to today): their permissions all count toward the 2 free ones. */
export function monthEdges(from, to, today) {
  const out = [];
  if (from > monthRange(ym(from))[0]) out.push([monthRange(ym(from))[0], addDays(from, -1)]);
  const end = monthRange(ym(to))[1] < today ? monthRange(ym(to))[1] : today;
  if (to < end) out.push([addDays(to, 1), end]);
  return out;
}

/** Permission days per person and month, from rows that cover whole months: Map of 'id|YYYY-MM' to a count. Same rule as monthSummary's Permission column. */
export function permCounts(rows) {
  const m = new Map();
  for (const r of rows) if (r.recorded && (r.status === 'PERM' || r.perm)) m.set(`${r.id}|${ym(r.date)}`, (m.get(`${r.id}|${ym(r.date)}`) ?? 0) + 1);
  return m;
}

/**
 * The half-day cuts for lateness (hours.js lateCuts, the same rule as the payroll summary): Map of 'id|YYYY-MM-DD' to 'third' or 'hour'.
 * The rows must cover whole months for the 3rd late to be right, as for permCounts.
 */
export function lateCutDays(rows) {
  const by = new Map();
  for (const r of rows) if (r.recorded) by.set(r.id, [...(by.get(r.id) ?? []), r]);
  const out = new Map();
  for (const [id, list] of by) {
    const marks = list.flatMap((r) => [{ att_date: r.date, status: r.status }, ...(r.perm ? [{ att_date: r.date, status: 'PERM' }] : [])]);
    const holidays = new Set(list.filter((r) => r.off).map((r) => r.date));
    const { byDate } = lateCuts(list.filter((r) => r.raw.in).map((r) => ({ att_date: r.date, check_in: r.raw.in })), { marks, holidays });
    for (const [date, kind] of byDate) out.set(`${id}|${date}`, kind);
  }
  return out;
}

export { cutText };

/** Per person and month: present, leave, absent, permission days, late days, minutes worked, days deducted. Then each person's total for the range. */
export function monthSummary(rows, codeOf, permByMonth = new Map(), cutDays = new Map()) {
  const by = new Map();
  const cutByMonth = new Map(); // 'id|YYYY-MM' -> days cut for lateness
  for (const key of cutDays.keys()) cutByMonth.set(key.slice(0, -3), (cutByMonth.get(key.slice(0, -3)) ?? 0) + 0.5);
  for (const r of rows) {
    if (!r.recorded) continue;
    const key = `${r.id}|${ym(r.date)}`;
    const s = by.get(key) ?? { id: r.id, name: r.name, ym: ym(r.date), present: 0, leave: 0, absent: 0, perm: 0, late: 0, minutes: 0, lop: 0 };
    by.set(key, s);
    const k = kindOf(r.status, codeOf);
    if (k) s[k]++;
    if (r.perm && r.status !== 'PERM') s.perm++; // an approved permission on a day marked something else still counts once
    if (r.status === 'LOP') s.lop++;
    if (r.lateMin > 0 && !(r.status === 'HL' || r.status === 'PERM' || r.perm) && new Date(`${r.date}T00:00:00Z`).getUTCDay() !== 0) s.late++;
    s.minutes += r.net ?? 0;
  }
  const months = [...by.values()]
    .map((s) => ({ ...s, deducted: s.absent + s.lop + 0.5 * Math.max(0, (permByMonth.get(`${s.id}|${s.ym}`) ?? s.perm) - FREE_PERMISSIONS) + (cutByMonth.get(`${s.id}|${s.ym}`) ?? 0) })) // the whole month's permissions, not just the days on screen
    .sort((a, b) => (a.name === b.name ? (a.ym < b.ym ? 1 : -1) : a.name.localeCompare(b.name)));
  const totals = new Map();
  for (const m of months) {
    const t = totals.get(m.id) ?? { id: m.id, name: m.name, ym: 'Total', present: 0, leave: 0, absent: 0, perm: 0, late: 0, minutes: 0, deducted: 0 };
    totals.set(m.id, t);
    for (const k of ['present', 'leave', 'absent', 'perm', 'late', 'minutes', 'deducted']) t[k] += m[k];
  }
  return { months, totals: [...totals.values()] };
}

/** Client-side filters on the rows already read: text (name or code), department, worker type, status ('-' = days with no record). */
export function filterRows(rows, { q = '', department = '', worker = '', status = '' }) {
  const text = q.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!text || r.name.toLowerCase().includes(text) || r.code.toLowerCase().includes(text)) &&
      (!department || r.department === department) &&
      (!worker || r.worker === worker) &&
      (!status || (status === '-' ? !r.recorded : r.status === status)),
  );
}
