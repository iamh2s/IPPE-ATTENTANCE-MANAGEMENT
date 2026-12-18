// Pure rules for the Overtime cards (spec M). The server decides everything; this only reads and words it.
import { fmtHours, hm12, showTime } from './hours.js';
import { HIDDEN } from './corrections.js';

export const OT_MAX = 480; // HR may set 0 to 8 hours; the server checks again

/** How a labourer's overtime reads: the hours HR set, or the hours the switch counted. */
export const hoursText = (r) => `${fmtHours(r.minutes)}${r.hr_set ? ', set by HR' : ''}`;

/** The times behind the hours, for the approver. A switch entry shows first ON, last OFF and the last time seen inside a zone. */
export function timesText(r) {
  if (!r.auto) return `${hm12(r.from)} to ${hm12(r.to)}`;
  const parts = [`ON ${hm12(r.from)}`];
  parts.push(r.check_out ? `last OFF ${showTime(r.check_out)}${r.auto_out ? ' (automatic)' : ''}` : 'not OFF yet');
  if (r.last_inside_at) parts.push(`last seen inside ${showTime(r.last_inside_at)}`);
  return parts.join(', ');
}

/** HR types hours as 2, 2.5 or 2:30. Returns { minutes } or { problem }. */
export function parseHours(input) {
  const t = String(input ?? '').trim();
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(t);
  const dec = /^\d{1,2}(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 60) : null;
  const minutes = m ? Number(m[1]) * 60 + Number(m[2]) : dec;
  if (minutes === null) return { problem: 'Type the hours as 2, 2.5 or 2:30.' };
  if (minutes > OT_MAX) return { problem: `Overtime is at most ${OT_MAX / 60} hours a day.` };
  return { minutes };
}

/** A labourer's month: approved and waiting minutes from get_overtime rows. ym 'YYYY-MM'. */
export function monthTotals(list, ym) {
  const sum = (status) => list.filter((r) => r.att_date.slice(0, 7) === ym && r.status === status).reduce((a, r) => a + r.minutes, 0);
  return { approved: sum('approved'), waiting: sum('pending') };
}

/** HR's reason for changing hours: required, plain text, at most 300 characters. '' when fine. */
export function reasonProblem(reason) {
  const t = String(reason ?? '').trim();
  if (!t) return 'Type a reason for the change.';
  if (t.length > 300) return 'Keep the reason within 300 characters.';
  if (HIDDEN.test(reason)) return 'Use plain text for the reason: no line breaks or hidden characters.';
  return '';
}
