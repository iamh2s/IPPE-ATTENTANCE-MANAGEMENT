// Attendance math. Pure: no DOM, no network. Spec: docs/CONTRACT.md section 10.

// Parsed as UTC so the weekday never depends on the viewer's time zone.
export const isSunday = (date) => new Date(date + 'T00:00:00Z').getUTCDay() === 0;
// A day off the calendar: a Sunday or a company holiday. holidays is a Set of 'YYYY-MM-DD' dates (the same rule as private.is_off_day on the server).
export const isOffDay = (date, holidays = new Set()) => isSunday(date) || holidays.has(date);

const byCode = (codes) => new Map(codes.map((c) => [c.code, c]));
const pv = (c) => Number(c?.present_value) || 0; // Postgres numeric may arrive as a string; unknown code = 0

export function summarizeMonth(records, codes) {
  const map = byCode(codes);
  const counts = {};
  let present = 0;
  for (const r of records) {
    counts[r.status] = (counts[r.status] || 0) + 1;
    present += pv(map.get(r.status));
  }
  return { counts, present, marked: records.length };
}

export function compOffBalance(records, codes, holidays = new Set()) {
  const map = byCode(codes);
  let earned = 0;
  let used = 0;
  for (const r of records) {
    const c = map.get(r.status);
    if (!c) continue;
    if (c.is_comp_off) used++;
    if (isOffDay(r.att_date, holidays) && pv(c) > 0) earned++;
  }
  return { earned, used, balance: earned - used };
}

// Cells that start with = + - @ tab or CR get a leading ' so Excel never runs them as formulas.
const cell = (v) => {
  if (v == null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};

// No BOM here: the download code adds it.
export const toCsv = (rows, columns) =>
  [columns, ...rows.map((r) => columns.map((c) => r[c]))].map((line) => line.map(cell).join(',')).join('\r\n');
