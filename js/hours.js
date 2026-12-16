// Work-hour rules, shown only: nothing here changes a status. Pure (no DOM, no network).
// Work day 9:00 to 18:00 in India time, lunch 60 minutes, late after 9:15, a full day is 8 net hours.
// shortcut: the rules are constants here; HR will edit them in the app in step I.
export const RULES = { startMin: 9 * 60, graceMin: 15, fullMin: 8 * 60, lunchMin: 60 };

const IST_SECONDS = 330 * 60;
const ms = (iso) => Date.parse(iso);

/** 'HH:MM' in India time, whatever the viewer's time zone. */
export const fmtTime = (iso) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(ms(iso));

/** The India date ('YYYY-MM-DD') of a moment, whatever zone the device is set to. */
export const indiaDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);

/** Late = the India clock minute shown is after 09:15 (09:16:00 or later), so the time shown and the label always agree. */
export const isLate = (checkIn) => {
  const sec = (((ms(checkIn) / 1000 + IST_SECONDS) % 86400) + 86400) % 86400;
  return Math.floor(sec / 60) > RULES.startMin + RULES.graceMin;
};

/** Late days in a month: late check-ins on working days only, not Sundays and not days marked HL or PERM (a default HR confirms). marks: [{ att_date, status }]. */
export const lateDays = (checkins, marks = []) => {
  const off = new Set(marks.filter((m) => m.status === 'HL' || m.status === 'PERM').map((m) => m.att_date));
  return checkins.filter((r) => r.check_in && isLate(r.check_in) && new Date(`${r.att_date}T00:00:00Z`).getUTCDay() !== 0 && !off.has(r.att_date)).length;
};

/** Whole minutes of the lunch taken; 0 when there was none or it is still running. */
export const lunchMinutes = (r) => (r?.lunch_start && r.lunch_end ? Math.floor((ms(r.lunch_end) - ms(r.lunch_start)) / 60000) : 0);

/** Minutes worked: check-in to check-out minus the lunch taken. null until checked out. */
// Rounded down once, on (total - lunch), so 7 h 59 min 30 s is 7 h 59 min.
export const netMinutes = (r) => {
  if (!(r?.check_in && r.check_out)) return null;
  const lunchMs = r.lunch_start && r.lunch_end ? ms(r.lunch_end) - ms(r.lunch_start) : 0;
  return Math.max(0, Math.floor((ms(r.check_out) - ms(r.check_in) - lunchMs) / 60000));
};

/** A day before `today` ('YYYY-MM-DD') with a check-in and no check-out: it counts no hours until a fix is approved. */
export const isMissed = (r, today) => !!r && !r.check_out && r.att_date < today;

export const isShort = (net) => net !== null && net < RULES.fullMin;
// An automatic check-out (the person left the zone) is a guess at the end of the day: it counts no overtime. Only a real check-out does.
export const overtimeMinutes = (net, r) => (net === null || r?.auto_out ? 0 : Math.max(0, net - RULES.fullMin));
export const lunchOverMinutes = (r) => Math.max(0, lunchMinutes(r) - RULES.lunchMin);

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
  if (r.lunch_start && !r.lunch_end) return 'lunch';
  return r.lunch_start ? 'out' : 'working';
};

/** The notes under a day, one wording for the dashboard card and the My attendance page. Empty for a normal day. */
export function dayNotes(r, today) {
  if (!r) return [];
  const net = netMinutes(r);
  const notes = [];
  if (net !== null) {
    if (isShort(net)) notes.push(`Short by ${fmtHours(RULES.fullMin - net)}`);
    if (overtimeMinutes(net, r)) notes.push(`Overtime ${fmtHours(overtimeMinutes(net, r))}`);
    if (!r.lunch_start) notes.push('No lunch taken');
    if (lunchOverMinutes(r)) notes.push(`Lunch ${fmtHours(lunchOverMinutes(r))} over`);
    if (r.auto_out) notes.push('Auto check-out, no overtime');
  } else if (isMissed(r, today)) notes.push('Missed check-out');
  return notes;
}

/** The message after an action succeeds, so a screen reader hears the result. r is the row the server returned. */
export const actionText = (name, r) =>
  ({
    check_in: () => `Checked in at ${fmtTime(r.check_in)}${isLate(r.check_in) ? ' (late)' : ''}.`,
    start_lunch: () => `Lunch started at ${fmtTime(r.lunch_start)}.`,
    end_lunch: () => `Lunch ended. ${fmtHours(lunchMinutes(r))} taken.`,
    check_out: () => `Checked out at ${fmtTime(r.check_out)}. Worked ${fmtHours(netMinutes(r) ?? 0)}.`,
  })[name]();
