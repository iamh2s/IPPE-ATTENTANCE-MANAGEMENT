// Work-hour rules, shown only: nothing here changes a status. Pure (no DOM, no network).
// RULES are the built-in rules, in force before the first work_rules row (2026-01-01). HR changes them in the app; each day uses
// the last rule that started on or before it (docs/specs/I-work-hours.md).
export const RULES = { startMin: 9 * 60, graceMin: 15, fullMin: 8 * 60, lunchMin: 60 };

let rules = []; // [{ effective_from, startMin, graceMin, fullMin, lunchMin }], oldest first; set from get_work_rules
/** The rows of get_work_rules (snake_case). */
export const setWorkRules = (rows) => {
  rules = rows
    .map((r) => ({ effective_from: r.effective_from, startMin: r.start_min, graceMin: r.grace_min, fullMin: r.full_min, lunchMin: r.lunch_min }))
    .sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1));
};
/** The rule in force on an India date ('YYYY-MM-DD'). */
export const ruleOn = (day) => {
  let hit = RULES;
  for (const r of rules) if (day >= r.effective_from) hit = r;
  return hit;
};

export const EVENING_MIN = 18 * 60 + 30; // 6:30 PM: the evening auto switch-OFF, the start of overtime, and when check-in closes for everyone but labourers (R4)
const IST_SECONDS = 330 * 60;
const ms = (iso) => Date.parse(iso);

/** 'HH:MM' in India time, whatever the viewer's time zone. */
export const fmtTime = (iso) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(ms(iso));

/** 12-hour text from minutes since midnight: 540 -> '9:00 AM', 720 -> '12:00 PM', 0 -> '12:00 AM'. The one place that builds it (no Intl hour12: some browsers write "pm" or a narrow space). */
export const clock12 = (min) => {
  const h = Math.floor(min / 60) % 24;
  return `${h % 12 || 12}:${String(min % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
/** 12-hour text from an 'HH:MM' value ('' stays ''). */
export const hm12 = (hm) => (hm ? clock12(Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5))) : '');
/** What a person reads for a moment: its India clock time in 12-hour text. fmtTime (24-hour) is for logic only. */
export const showTime = (iso) => hm12(fmtTime(iso));

/** The India date ('YYYY-MM-DD') of a moment, whatever zone the device is set to. */
export const indiaDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);

/**
 * How late a day's first check-in is, by that day's own rule (docs/specs/R-zones-od-late.md, R3). The India clock minute shown counts:
 * 'late' = after start + grace and before start + 60 min (9:16 to 9:59 with the built-in rule);
 * 'hour' = start + 60 min or later, and before 6:30 PM (an ON from 6:30 PM is overtime, never late); otherwise null.
 */
export const lateKind = (checkIn) => {
  if (!checkIn) return null;
  const sec = (((ms(checkIn) / 1000 + IST_SECONDS) % 86400) + 86400) % 86400;
  const rule = ruleOn(indiaDate(ms(checkIn)));
  const min = Math.floor(sec / 60);
  if (min <= rule.startMin + rule.graceMin || min >= EVENING_MIN) return null;
  return min >= rule.startMin + 60 ? 'hour' : 'late';
};
/** What a day that costs half a day says, in the card, in History and in the exports. */
export const cutText = (kind) => (kind === 'third' ? '0.5 day deducted (3rd late)' : kind === 'hour' ? '0.5 day deducted (1 hour late)' : '');
/** Late in either way: the "(late)" notes. */
export const isLate = (checkIn) => lateKind(checkIn) !== null;

/** The card's line about the hours of one India date, from that day's rule. */
export const dayRuleText = (day) => {
  const r = ruleOn(day);
  return `Work is ${clock12(r.startMin)} to ${clock12(r.startMin + r.fullMin + r.lunchMin)}. Late after ${clock12(r.startMin + r.graceMin)}.`;
};

/** Late days in a month: late check-ins on working days only, not Sundays and not days marked HL or PERM (a default HR confirms). marks: [{ att_date, status }]. */
export const lateDays = (checkins, marks = []) => {
  const off = new Set(marks.filter((m) => m.status === 'HL' || m.status === 'PERM').map((m) => m.att_date));
  return checkins.filter((r) => r.check_in && isLate(r.check_in) && new Date(`${r.att_date}T00:00:00Z`).getUTCDay() !== 0 && !off.has(r.att_date)).length;
};

/**
 * The half-day cuts for lateness (R3), from one person's first check-ins: [{ att_date, check_in }]. Counted per calendar month, in date order;
 * Sundays, company holidays (a Set) and days marked HL or PERM (marks: [{ att_date, status }]) are skipped.
 * Every 3rd 'late' day of a month and every 'hour' day is 0.5 day. byDate says which: 'third' or 'hour'. Days, never money.
 */
export const lateCuts = (checkins, { marks = [], holidays = new Set() } = {}) => {
  const off = new Set(marks.filter((m) => m.status === 'HL' || m.status === 'PERM').map((m) => m.att_date));
  const out = { late: 0, hour: 0, cut: 0, byDate: new Map() };
  const seen = new Map(); // month -> late days so far
  for (const r of [...checkins].sort((a, b) => (a.att_date < b.att_date ? -1 : a.att_date > b.att_date ? 1 : 0))) {
    const kind = lateKind(r.check_in);
    if (!kind || new Date(`${r.att_date}T00:00:00Z`).getUTCDay() === 0 || holidays.has(r.att_date) || off.has(r.att_date)) continue;
    if (kind === 'hour') {
      out.hour++;
      out.cut += 0.5;
      out.byDate.set(r.att_date, 'hour');
      continue;
    }
    out.late++;
    const n = (seen.get(r.att_date.slice(0, 7)) ?? 0) + 1;
    seen.set(r.att_date.slice(0, 7), n);
    if (n % 3 === 0) {
      out.cut += 0.5;
      out.byDate.set(r.att_date, 'third');
    }
  }
  return out;
};

/** Whole minutes of the lunch taken; 0 when there was none or it is still running. */
export const lunchMinutes = (r) => (r?.lunch_start && r.lunch_end ? Math.floor((ms(r.lunch_end) - ms(r.lunch_start)) / 60000) : 0);

/** Whole minutes switched OFF between the first ON and the last OFF (away_secs); 0 on rows from before the one switch. */
export const awayMinutes = (r) => Math.floor((r?.away_secs ?? 0) / 60);

/** Minutes worked: first check-in to last check-out minus the time switched OFF (and a lunch, on old days). null until switched OFF. */
// Rounded down once, on the whole sum, so 7 h 59 min 30 s is 7 h 59 min.
export const netMinutes = (r) => {
  if (!(r?.check_in && r.check_out)) return null;
  const lunchMs = r.lunch_start && r.lunch_end ? ms(r.lunch_end) - ms(r.lunch_start) : 0;
  return Math.max(0, Math.floor((ms(r.check_out) - ms(r.check_in) - lunchMs - (r.away_secs ?? 0) * 1000) / 60000));
};

/** India minutes since midnight now. */
export const nowMin = (d = new Date()) => { const [h, m] = fmtTime(d.toISOString()).split(':'); return Number(h) * 60 + Number(m); };

/** A day before `today` ('YYYY-MM-DD') with a check-in and no check-out: it counts no hours until a fix is approved. */
export const isMissed = (r, today) => !!r && !r.check_out && r.att_date < today;

export const isShort = (net, day) => net !== null && net < ruleOn(day).fullMin;
// An automatic check-out (the person left the zone) is a guess at the end of the day: it counts no overtime. Only a real check-out does.
export const overtimeMinutes = (net, r) => (net === null || r?.auto_out ? 0 : Math.max(0, net - ruleOn(r?.att_date).fullMin));

/** 485 -> '8 h 05 min'; 45 -> '45 min'. */
export const fmtHours = (min) => {
  const h = Math.floor(min / 60);
  const m = String(min % 60).padStart(2, '0');
  return h ? `${h} h ${m} min` : `${min} min`;
};

/** Which button the person needs next, from today's row (or none). */
export const stage = (r) => {
  if (!r) return 'in';
  if (r.check_out) return 'done';
  return 'working';
};

/** The notes under a day, one wording for the dashboard card and the My attendance page. Empty for a normal day. */
export function dayNotes(r, today) {
  if (!r) return [];
  const net = netMinutes(r);
  const notes = [];
  if (net !== null) {
    if (isShort(net, r.att_date)) notes.push(`Short by ${fmtHours(ruleOn(r.att_date).fullMin - net)}`);
    if (overtimeMinutes(net, r)) notes.push(`Overtime ${fmtHours(overtimeMinutes(net, r))}`);
    if (awayMinutes(r)) notes.push(`Switched off ${fmtHours(awayMinutes(r))}`);
    if (r.auto_out) notes.push('Auto check-out, no overtime');
  } else if (isMissed(r, today)) notes.push('Missed check-out');
  return notes;
}

/** The message after an action succeeds, so a screen reader hears the result. r is the row the server returned. */
export const actionText = (name, r, offDay = false) => // offDay: a Sunday or company holiday, when nothing is late
  ({
    check_in: () => {
      const t = r.on_at ?? r.check_in; // the answer's on_at is this ON; check_in stays the day's first
      if (!offDay && Number(fmtTime(t).slice(0, 2)) * 60 + Number(fmtTime(t).slice(3)) >= EVENING_MIN) return `Overtime from ${showTime(t)}.`;
      const first = !offDay && t === r.check_in;
      return `Checked in at ${showTime(t)}${first && isLate(r.check_in) ? ' (late)' : ''}.${first && lateKind(r.check_in) === 'hour' ? ` ${cutText('hour')}.` : ''}`; // the 3rd late needs the month: the card says that one
    },
    check_out: () => `Checked out at ${showTime(r.check_out)}. Worked ${fmtHours(netMinutes(r) ?? 0)}.`,
  })[name]();
