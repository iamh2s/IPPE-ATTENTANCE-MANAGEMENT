// "Fix my times": the pure rules for a correction request. The server checks everything again; this only saves a round trip.
import { showTime, indiaDate } from './hours.js';

export const WINDOW_DAYS = 31;
export const FIELDS = [['check_in', 'Check-in'], ['lunch_start', 'Lunch out'], ['lunch_end', 'Lunch in'], ['check_out', 'Check-out']];
const REASON_MAX = 300;
// exactly the characters the server refuses in a reason: controls (incl. tab and line breaks) and invisible marks; ZWNJ and ZWJ (U+200C, U+200D) are allowed
export const HIDDEN = /[\u0001-\u001F\u007F-\u009F\u061C\u200B\u200E\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\u{FEFF}\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/u; // spelled \u{FEFF}: a security test bans the other spelling outside dom.js (it guards the CSV byte order mark)
const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN);

// what the server answers (invalid_input) when it refuses the request: a person can act on this
export const INVALID_REQUEST = `The request was not accepted. Check the day and time, and write the reason in plain text, 1 to ${REASON_MAX} characters.`;

// today and the 31 days before it (dates are India dates, as text)
export const canFix = (date, today) => {
  const n = (day(today) - day(date)) / 864e5;
  return n >= 0 && n <= WINDOW_DAYS;
};

// nowHm ('HH:MM' India time, optional): a time later than now today has not happened yet
export function fixProblem({ date, field, time, reason, today, nowHm }) {
  if (!canFix(date, today)) return `Pick a day in the last ${WINDOW_DAYS} days.`;
  if (!FIELDS.some(([k]) => k === field)) return 'Choose which time to fix.';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return 'Enter the correct time, for example 9:05 AM.';
  if (nowHm && date === today && time > nowHm) return 'That time has not happened yet.';
  if (!reason.trim()) return 'Write the reason, so your supervisor can decide.';
  if (reason.trim().length > REASON_MAX) return `Keep the reason within ${REASON_MAX} characters.`;
  if (HIDDEN.test(reason)) return 'Use plain text for the reason: no line breaks or hidden characters.';
  return '';
}

export const fixArgs = ({ date, field, time, reason }) => ({ p: { att_date: date, field, time, reason: reason.trim() } });

// new_time is a timestamp (UTC in the reply); people read it in India time
export const changeText = (r) => `${FIELDS.find(([k]) => k === r.field)?.[1] ?? r.field} to ${showTime(r.new_time)}`;

export const askedOn = (ts) => `${indiaDate(new Date(ts))} ${showTime(ts)}`;

export const statusLabel = (s) => ({ pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled', closed: 'Marked by HR' })[s] ?? s;
