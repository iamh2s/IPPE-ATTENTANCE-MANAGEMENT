// Slice P: the leave balance card and HR's adjust form. Pure. The server computes the balances; this only words them.
import { HIDDEN } from './corrections.js';
import { fmtDate } from './dom.js';

export const ADJUST_CODES = ['CL', 'SL', 'EL', 'CO'];
// "A new joiner's month": the owner's 0.75 SL per month is not a half-day step, so it is rounded to 1 (HR can change the form first).
export const JOINER_MONTH = [{ code: 'CL', days: 1 }, { code: 'SL', days: 1 }];
const NAME = { CL: 'Casual leave (CL)', SL: 'Sick leave (SL)', EL: 'Earned leave (EL)', CO: 'Comp-off' };
const EL_YEARLY = 15;
const n = (x) => String(x);

/** b: one get_leave_balance row. Returns [{ key, label, text, over, locked }] for the lines the person has. */
export function balanceLines(b, today) {
  const line = (key, used, left) => ({ key, label: NAME[key], text: left < 0 ? `${n(used)} used, over by ${n(-left)}` : `${n(used)} used, ${n(left)} left`, over: left < 0, locked: false });
  const out = [line('CL', b.cl.used, b.cl.balance), line('SL', b.sl.used, b.sl.balance)];
  if (b.el.eligible) {
    if (b.el.unlocks_on && b.el.unlocks_on > today) out.push({ key: 'EL', label: NAME.EL, text: `${EL_YEARLY} days, unlocks on ${fmtDate(b.el.unlocks_on)}`, over: false, locked: true });
    else out.push(line('EL', b.el.used, b.el.balance));
  }
  out.push(line('CO', b.co.used, b.co.balance));
  return out;
}

export function adjustProblem({ person, code, days, reason }) {
  if (!person) return 'Choose the person.';
  if (!ADJUST_CODES.includes(code)) return 'Choose the type: CL, SL, EL or comp-off.';
  if (!Number.isFinite(days) || days === 0 || Math.abs(days) > 31 || (days * 2) % 1 !== 0) return 'Days must be a step of 0.5 (for example 1 or -0.5), not 0, and at most 31 either way.';
  const r = reason.trim();
  if (!r) return 'Write the reason. The person can read it.';
  if (r.length > 300) return 'Keep the reason within 300 characters.';
  if (HIDDEN.test(reason)) return 'Use plain text for the reason: no line breaks or hidden characters.';
  return '';
}

export const adjustText = (a) => `${a.code} ${a.days > 0 ? '+' : ''}${n(a.days)}: ${a.reason} (${a.created_by_name})`;

const OF = { CL: ['cl', 'casual leave'], HL: ['cl', 'casual leave'], SL: ['sl', 'sick leave'], EL: ['el', 'earned leave'] };

/** An employee's request against the balance (the server refuses too). bal: this person's get_leave_balance row, or null when it could not be read. */
export function leaveBalanceProblem({ code, days, from, bal }) {
  if (!bal || !OF[code]) return ''; // LOP and CO have no yearly balance here; CO is checked by comp-off rules
  const [key, name] = OF[code];
  if (code === 'EL' && bal.el.unlocks_on && from < bal.el.unlocks_on) return `Earned leave starts on ${fmtDate(bal.el.unlocks_on)}. Pick a day from then.`;
  const left = bal[key].balance;
  return days > left ? `You have ${n(left)} ${name} left, and this asks for ${n(days)}. Ask for fewer days or choose another type.` : '';
}

/** HR may approve beyond a balance, but the screen warns first. r: the leave request; bal: that person's get_leave_balance row (or null). '' = no warning. */
export function approveBeyondText(r, bal) {
  if (!bal || !OF[r.code]) return '';
  const [key, name] = OF[r.code];
  const left = bal[key].balance;
  return r.days > left ? `${r.full_name} has ${n(left)} ${name} left and this asks for ${n(r.days)}. Approving marks the days anyway and the balance goes below zero. Approve anyway?` : '';
}

/** The same lines as balanceLines, for the history header: allowed (allowance and HR adjustments), used and left. */
export function balanceDetail(b, today) {
  const full = (key, x) => ({ key, label: NAME[key], text: `allowed ${n(x.allowance + x.adjusted)}, used ${n(x.used)}, left ${n(x.balance)}`, over: x.balance < 0, locked: false });
  return balanceLines(b, today).map((l) => {
    if (l.key === 'CL' || l.key === 'SL') return full(l.key, b[l.key.toLowerCase()]);
    if (l.key === 'EL' && !l.locked) return full('EL', b.el);
    if (l.key === 'CO') return { ...l, text: `earned ${n(b.co.earned)}, used ${n(b.co.used)}, left ${n(b.co.balance)}` };
    return l;
  });
}
