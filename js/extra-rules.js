// Pure rules for the OD request (slice O), overtime entry (O) and permission (P) forms. The server checks everything again.
import { HIDDEN } from './corrections.js';
import { isOffDay } from './holidays-rules.js';
import { hm12, fmtHours, showTime, netMinutes, EVENING_MIN } from './hours.js';
import { hoursText, timesText } from './overtime-rules.js';

export const FREE_PERMISSIONS = 2; // free per calendar month; the 3rd and later cost half a day
export const PERMISSION_MAX_MIN = 120;
export const REASON_MAX = 300;
const BACK = 7, AHEAD = 90, OT_BACK = 31;

const real = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const gap = (a, b) => (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5;
const hm = (s) => (/^\d{2}:\d{2}$/.test(s) ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : null);

export const minutesBetween = (from, to) => {
  const a = hm(from), b = hm(to);
  return a === null || b === null || b <= a ? 0 : b - a;
};

const text = (label, v, max) => {
  const t = v.trim();
  if (!t) return `Write the ${label}.`;
  if (t.length > max) return `Keep the ${label} within ${max} characters.`;
  if (HIDDEN.test(v)) return `Use plain text for the ${label}: no line breaks or hidden characters.`;
  return '';
};
const window7to90 = (date, today) => {
  if (!real(date)) return 'Pick the day.';
  if (gap(today, date) > BACK) return `The day can be at most ${BACK} days ago. Ask HR to mark older days.`;
  if (gap(date, today) > AHEAD) return `The day can be at most ${AHEAD} days ahead.`;
  return '';
};

export function odProblem({ date, from, to, place, reason, today, holidays = new Set() }) {
  const off = real(date) && isOffDay(date, holidays) ? 'On-duty cannot be asked for a Sunday or a company holiday. If you work on one, HR marks you present.' : '';
  return window7to90(date, today) || off || odTimesProblem(from, to) || text('place', place, 100) || text('reason', reason, REASON_MAX);
}

// The OD window (Spec R2): both times, To after From, and no later than 6:30 PM. The server checks again.
const odTimesProblem = (from, to) => {
  if (hm(from) === null) return 'Enter the time you start on duty (From).';
  if (hm(to) === null) return 'Enter the time you finish on duty (To).';
  if (hm(to) <= hm(from)) return 'To must be after From, on the same day.';
  if (hm(to) > EVENING_MIN) return 'On duty can end at 6:30 PM at the latest.';
  return '';
};

const OT_START = EVENING_MIN; // the work day ends at 6:30 PM; request_overtime refuses an earlier start (overtime_outside)

export function overtimeProblem({ date, from, to, note, today, now }) {
  if (!real(date)) return 'Pick the day.';
  if (date > today) return 'That day has not happened yet.';
  if (gap(today, date) > OT_BACK) return `The day can be at most ${OT_BACK} days ago.`;
  if (hm(from) === null) return 'Enter the time you started the extra work (From).';
  if (hm(to) === null) return 'Enter the time you finished the extra work (To).';
  if (hm(from) < OT_START) return 'Overtime starts at 6:30 PM or later.';
  if (hm(to) <= hm(from)) return 'To must be after From, on the same day.';
  if (date === today && to > now) return 'That time has not happened yet today.';
  return text('note', note, REASON_MAX);
}

export function permissionProblem({ date, from, to, reason, today, holidays }) {
  const d = window7to90(date, today);
  if (d) return d;
  if (isOffDay(date, holidays)) return 'A permission cannot be asked for a Sunday or a company holiday. Pick a working day.';
  if (hm(from) === null) return 'Enter the time you will leave (From).';
  if (hm(to) === null) return 'Enter the time you will be back (To).';
  if (hm(to) <= hm(from)) return 'To must be after From, on the same day.';
  if (minutesBetween(from, to) > PERMISSION_MAX_MIN) return 'For more than 2 hours, ask for a half-day leave.';
  return text('reason', reason, REASON_MAX);
}

/** My permissions in the calendar month of `date`: waiting and approved ones use up the free ones. list: get_permissions rows. */
export function permissionsInMonth(list, date) {
  const used = list.filter((r) => r.att_date.slice(0, 7) === date.slice(0, 7) && (r.status === 'pending' || r.status === 'approved')).length;
  const over = used >= FREE_PERMISSIONS;
  return { used, free: FREE_PERMISSIONS, over, text: `Permissions this month: ${used} of ${FREE_PERMISSIONS} free`, warning: over ? 'This permission will cost half a day.' : '' };
}

/** An OD in a list: the place, and the times when the request has them (requests made before the window existed do not). */
export const odText = (r) => `On duty at ${r.place}${r.from && r.to ? `, ${hm12(r.from)} to ${hm12(r.to)}` : ''}`;

/** What the check-in card and "Show my zones" say on a day with an approved OD. od: { from, to } from my_zones, 'HH:MM' (null on a request without times). */
export const odWindowText = (od) =>
  od.from && od.to
    ? `OD today, ${hm12(od.from)} to ${hm12(od.to)}: check-in works anywhere in this time. After ${hm12(od.to)}, be inside a work zone or you are checked out.`
    : 'OD today: check-in works anywhere all day.';
/** What the approver checks an overtime request against: the day's check-in and check-out, read live by the server. */
export function overtimeDayText(r) {
  if (r.auto) return timesText(r); // made by the switch: first ON, last OFF, last seen inside
  if (!r.check_in) return 'No check-in on record for this day';
  if (!r.check_out) return `Checked in ${showTime(r.check_in)}, no check-out yet`;
  return `Checked in ${showTime(r.check_in)}, out ${showTime(r.check_out)}${r.auto_out ? ' (automatic)' : ''}`;
}

export const overtimeText = (r) => (r.auto || r.hr_set ? `Overtime ${hoursText(r)}` : `Overtime ${hm12(r.from)} to ${hm12(r.to)} (${fmtHours(r.minutes)})`);
export const permissionText = (r) => `Permission ${hm12(r.from)} to ${hm12(r.to)} (${fmtHours(r.minutes)})`;

/** A holiday-work request (get_holiday_work_requests): the day's times in 12-hour form and the hours worked. The times are read live from the check-in. */
export function holidayWorkText(r) {
  if (!r.check_in) return 'Holiday work: no check-in time on record';
  const parts = [`in ${showTime(r.check_in)}`];
  if (!r.check_out) return `Holiday work: ${parts.join(', ')}, no check-out yet`;
  parts.push(`out ${showTime(r.check_out)}`, `worked ${fmtHours(netMinutes(r))}`);
  return `Holiday work: ${parts.join(', ')}`;
}

/** What the person who worked reads about their request. */
export const holidayWorkStatus = (r) =>
  ({ pending: 'Waiting for HR', approved: r.earns ? 'Approved: comp-off added' : 'Approved', rejected: `Not approved: ${r.reason ?? ''}`.trim(), closed: 'Marked by HR' })[r.status] ?? r.status;

/** HR's reason for rejecting: required, plain text, at most 300 characters. '' when fine. */
export function holidayRejectProblem(reason) {
  if (!reason.trim()) return 'Type a reason to reject.';
  if (reason.trim().length > REASON_MAX) return `Keep the reason within ${REASON_MAX} characters.`;
  if (HIDDEN.test(reason)) return 'Use plain text for the reason: no line breaks or hidden characters.';
  return '';
}

/** HR's Dashboard line. */
export const holidayWaitingText = (n) => `${n} holiday-work request${n === 1 ? '' : 's'} waiting`;
