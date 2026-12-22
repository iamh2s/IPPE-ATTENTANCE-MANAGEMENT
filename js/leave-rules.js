// Leave requests: the pure rules. The server checks everything again; this only saves a round trip and tells people what to fix.
import { HIDDEN } from './corrections.js';
import { isOffDay } from './holidays-rules.js';
import { fmtDate } from './dom.js';

export const LEAVE_CODES = ['CL', 'SL', 'EL', 'HL', 'LOP', 'CO']; // the same list as private.leave_codes()
export const REASON_MAX = 300;
export const BACK_DAYS = 7; // the first day at most this far back
export const AHEAD_DAYS = 90; // the last day at most this far ahead
export const MAX_DAYS = 31; // calendar days in one request

export const YEAR_TEXT = "Leave can't run into the next year. Ask for two leaves: one up to 31 Dec, one from 1 Jan."; // the server keeps a request in one leave year
export const refusalYear = (from, to) => from.slice(0, 4) !== to.slice(0, 4); // true: that is why the server refused it

const real = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const gap = (a, b) => (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5;

// The days a request takes: its working days (not a Sunday or holiday), half a day each for HL. Same rule as private.leave_days.
export function leaveDays(from, to, code, holidays) {
  let n = 0;
  for (let d = from; d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 864e5).toISOString().slice(0, 10)) if (!isOffDay(d, holidays)) n++;
  return code === 'HL' ? n / 2 : n;
}

export function leaveProblem({ code, from, to, reason, today, holidays }) {
  if (!LEAVE_CODES.includes(code)) return 'Choose the type of leave.';
  if (!real(from)) return 'Pick the first day of your leave.';
  if (!real(to)) return 'Pick the last day of your leave.';
  if (to < from) return 'The last day cannot be before the first day.';
  if (refusalYear(from, to)) return YEAR_TEXT;
  if (gap(today, from) > BACK_DAYS) return `The first day can be at most ${BACK_DAYS} days ago. Ask HR to mark older days.`;
  if (gap(to, today) > AHEAD_DAYS) return `The last day can be at most ${AHEAD_DAYS} days ahead.`;
  if (gap(to, from) >= MAX_DAYS) return `Ask for at most ${MAX_DAYS} days at a time.`;
  if (code === 'HL' && to !== from) return 'Half-day leave is for one day. Pick the same day twice.';
  if (leaveDays(from, to, code, holidays) === 0) return 'These days have no working day: they are Sundays or holidays.';
  if (!reason.trim()) return 'Write the reason, so your supervisor can decide.';
  if (reason.trim().length > REASON_MAX) return `Keep the reason within ${REASON_MAX} characters.`;
  if (HIDDEN.test(reason)) return 'Use plain text for the reason: no line breaks or hidden characters.';
  return '';
}

export const leaveRange = (from, to) => (from === to ? fmtDate(from) : `${fmtDate(from)} to ${fmtDate(to)}`);

// "Casual leave, 3 days": the code's label when known, else the code
export const leaveText = (r, codeOf) => `${codeOf.get(r.code)?.label ?? r.code}, ${r.days} ${r.days === 1 ? 'day' : r.days === 0.5 ? 'day' : 'days'}`;

// What an approval did, from decide_leave's { written, skipped: [{ date, why }] }
export function leaveResultText({ written, skipped }) {
  const marked = `Marked ${written} ${written === 1 ? 'day' : 'days'}.`;
  if (!skipped.length) return marked;
  const why = [...new Set(skipped.map((s) => (s.why === 'marked' ? 'already marked' : 'Sunday or holiday')))];
  return `${marked} Skipped ${skipped.length}: ${why.join(', ')}.`;
}
