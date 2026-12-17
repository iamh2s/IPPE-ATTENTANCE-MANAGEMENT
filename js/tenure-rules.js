// Tenure bands: how long someone has worked here, from the date of joining to today (or to the date of leaving), counted in whole
// calendar months. The taglines are the owner's draft: change them here only. Pure (no DOM, no network).

// minMonths: the band starts when this many months are complete. fam: one of the existing colour pairs (dom.js FAMILIES); the tagline is the text.
export const TENURE = [
  { minMonths: 0, tagline: 'Just joined, welcome!', fam: 'blue' },
  { minMonths: 6, tagline: 'Finding their feet', fam: 'violet' },
  { minMonths: 12, tagline: 'Growing with IPPE', fam: 'green' },
  { minMonths: 60, tagline: 'Trusted hand', fam: 'amber' },
  { minMonths: 120, tagline: 'Pillar of the team', fam: 'blue' },
  { minMonths: 180, tagline: 'IPPE veteran', fam: 'violet' },
  { minMonths: 240, tagline: 'IPPE legend', fam: 'green' },
];

const parts = (d) => d.split('-').map(Number);
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12

/** Whole months from `from` to `to` ('YYYY-MM-DD'); an anniversary on a day the month lacks falls on that month's last day. */
export function monthsCompleted(from, to) {
  const [fy, fm, fd] = parts(from);
  const [ty, tm, td] = parts(to);
  let n = (ty - fy) * 12 + (tm - fm);
  if (td < Math.min(fd, lastDay(ty, tm))) n--;
  return Math.max(0, n);
}

const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** The band of a person, or null when there is no date of joining (or it is after the end day). to: today; leaving: date of leaving, if any. */
export function tenureBand(doj, to, leaving) {
  if (!isDay(doj)) return null;
  const end = isDay(leaving) && leaving < to ? leaving : to;
  if (doj > end) return null;
  const months = monthsCompleted(doj, end);
  return { ...TENURE.filter((b) => months >= b.minMonths).at(-1), months };
}

/** '2 years 3 months', '5 months', 'less than a month'; '' without a usable date of joining. */
export function tenureText(doj, to, leaving) {
  const b = tenureBand(doj, to, leaving);
  if (!b) return '';
  const y = Math.floor(b.months / 12);
  const m = b.months % 12;
  const part = (n, w) => (n ? `${n} ${w}${n === 1 ? '' : 's'}` : '');
  return [part(y, 'year'), part(m, 'month')].filter(Boolean).join(' ') || 'less than a month';
}

/** The People form: the date of leaving may be empty, but not before the date of joining (the table checks it again). */
export const leavingProblem = (doj, leaving) => (isDay(doj) && isDay(leaving) && leaving < doj ? 'The date of leaving cannot be before the date of joining.' : '');
