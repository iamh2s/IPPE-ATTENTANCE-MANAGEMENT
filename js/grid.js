// Book1 layout: one row per employee, one column per day, then totals. Pure: no DOM, no network.
import { summarizeMonth } from './report.js';
import { family } from './dom.js';
import { toXlsx } from './xlsx.js';
import { netMinutes, lateDays } from './hours.js';
import { isOffDay } from './holidays-rules.js';

// One soft fill + dark text per colour family; the family of a code is decided once, in dom.js (the on-screen chips use it too).
const TONE = {
  green: ['C6EFCE', '1E5C1E'], red: ['F8CBCB', '7A1B1B'], amber: ['FFE699', '6B4A00'],
  violet: ['E4DFEC', '43306B'], blue: ['BDD7EE', '1B3F66'], gray: ['D9D9D9', '404040'],
};

export const STYLES = {
  title: { fill: '1F3864', color: 'FFFFFF', bold: true, size: 14, align: 'center' },
  head: { fill: '2F5597', color: 'FFFFFF', bold: true, align: 'center' },
  sun: { fill: '7F7F7F', color: 'FFFFFF', bold: true, align: 'center' },
  sum: { fill: '1F6F6B', color: 'FFFFFF', bold: true, align: 'center' },
  text: { align: 'left' },
  mid: { align: 'center' },
  total: { fill: 'EDEDED', color: '1A1A1A', bold: true, align: 'center' },
  ...Object.fromEntries(Object.entries(TONE).map(([k, [fill, color]]) => [k, { fill, color, align: 'center' }])),
};

const dayCount = (ym) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).getUTCDate();
const isOff = (ym, d, holidays) => isOffDay(`${ym}-${String(d).padStart(2, '0')}`, holidays);

// One person's month from their get_checkins rows: hours worked (decimal, 2 places) and late days (working days only, see lateDays). A day with no check-out counts no hours.
export const workTotals = (checkins, marks = []) => ({
  hours: Math.round((checkins.reduce((m, r) => m + (netMinutes(r) ?? 0), 0) / 60) * 100) / 100,
  late: lateDays(checkins, marks),
});

// people: [{ emp_code, full_name, department, doj, phone, balance?, records: [{ att_date, status, note? }] }].
// codes: the status_codes rows to give a column each (the caller decides; a code with zero uses still gets its column).
// checkins (optional, get_checkins rows): when any person has it, Hours worked and Late days columns are added.
// notes: add a Notes column ("3: late; 9: site visit"). Returns { head, rows, legend, csv, columns }.
// The CSV leaves phone out on purpose: Excel turns a phone in a CSV into 9.2E+11. The Excel file keeps it, as text.
// holidays (optional, a Set of 'YYYY-MM-DD'): those day columns get the Sunday colour too.
export function buildGrid({ ym, people, codes, notes = false, holidays }) {
  const n = dayCount(ym);
  const dayNums = Array.from({ length: n }, (_, i) => i + 1);
  const byCode = new Map(codes.map((c) => [c.code, c]));
  const shown = codes.map((c) => c.code);
  const tone = (code) => family(code, byCode.get(code));
  const withBalance = people.some((p) => p.balance != null);
  const withHours = people.some((p) => p.checkins);

  const head = [
    ...['S.No', 'Employee Code', 'Employee Name', 'Department', 'DOJ', 'Phone No'].map((v) => ({ v, s: 'head' })),
    ...dayNums.map((d) => ({ v: String(d), s: isOff(ym, d, holidays) ? 'sun' : 'head' })),
    ...shown.map((v) => ({ v, s: 'sum' })),
    ...['Present days', 'Days marked', ...(withHours ? ['Hours worked', 'Late days'] : []), ...(withBalance ? ['Comp-off balance'] : [])].map((v) => ({ v, s: 'sum' })),
    ...(notes ? [{ v: 'Notes', s: 'sum' }] : []),
  ];

  const rows = people.map((p, i) => {
    const byDay = new Map(p.records.map((r) => [Number(r.att_date.slice(8)), r.status]));
    const sum = summarizeMonth(p.records, codes);
    const wt = workTotals(p.checkins ?? [], p.records);
    return [
      { v: i + 1, s: 'mid' },
      { v: p.emp_code, s: 'mid' },
      { v: p.full_name, s: 'text' },
      { v: p.department ?? '', s: 'text' },
      { v: p.doj ? p.doj.split('-').reverse().join('.') : '', s: 'mid' }, // 01.08.2024, as in Book1
      { v: p.phone ?? '', s: 'mid' },
      ...dayNums.map((d) => {
        const st = byDay.get(d);
        return st ? { v: st, s: tone(st) } : { v: '', s: 'mid' };
      }),
      ...shown.map((c) => ({ v: sum.counts[c] ?? 0, s: 'total' })),
      { v: sum.present, s: 'total' },
      { v: sum.marked, s: 'total' },
      ...(withHours ? [{ v: wt.hours, s: 'total' }, { v: wt.late, s: 'total' }] : []),
      ...(withBalance ? [{ v: p.balance ?? 0, s: 'total' }] : []),
      ...(notes
        ? [{ v: p.records.filter((r) => r.note).map((r) => `${Number(r.att_date.slice(8))}: ${r.note}`).join('; '), s: 'text' }]
        : []),
    ];
  });

  const legend = codes.map((c) => ({ code: c.code, label: c.label ?? '', s: tone(c.code) }));
  const csvCols = head.map((h) => h.v).filter((v) => v !== 'Phone No');
  const csv = rows.map((r) => ({ ...Object.fromEntries(r.map((c, k) => [head[k].v, c.v])), Month: ym }));
  return { head, rows, legend, csv, columns: [...csvCols, 'Month'] };
}

// The coloured file: title bar, header, one row per person, then what each code means. Names and codes stay frozen while the days scroll.
export const gridXlsx = (title, g) =>
  toXlsx({
    rows: [
      [{ v: title, s: 'title' }],
      g.head,
      ...g.rows,
      [],
      ...g.legend.map((l) => [{ v: '', s: 'text' }, { v: l.code, s: l.s }, { v: l.label, s: 'text' }]),
    ],
    styles: STYLES,
    widths: [6, 14, 26, 18, 12, 14, ...g.head.slice(6).map((h) => (h.v === 'Notes' ? 40 : h.s === 'sum' ? 14 : 4.5))],
    freeze: [3, 2],
    sheet: 'ATTENDANCE',
  });
