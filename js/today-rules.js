// Today card: who has not checked in today. Pure: no DOM, no network. The check-in rules come from hours.js.
import { stage } from './hours.js';

// Who the numbers are about: HR everyone, a supervisor their team, anyone else only themselves. Shared by the dashboard and the Today card.
export function rosterOf({ me, profiles }) {
  if (me.role === 'hr') return profiles.filter((p) => p.active);
  if (me.role === 'supervisor') return profiles.filter((p) => p.active && p.supervisor_id === me.id && p.id !== me.id);
  return [profiles.find((p) => p.id === me.id) ?? me];
}

// The order of the states is the order they are shown in.
// The order the states are shown in. A mark code outside the list gets its own state, 'mark:<code>'.
export const STATES = ['in', 'lunch', 'out', 'auto', 'leave', 'permission', 'duty', 'wfh', 'holiday', 'present', 'absent', 'notIn'];

export const LABEL = {
  in: 'In', lunch: 'On lunch', out: 'Out', auto: 'Auto-out (left the zone)', leave: 'On leave', permission: 'Permission (part day)',
  duty: 'On duty', wfh: 'WFH', holiday: 'Holiday', present: 'Marked present', absent: 'Marked absent', notIn: 'Not checked in',
};

// Marks with no check-in row. Leave codes are the five the HR list calls leave.
const MARK = { CL: 'leave', SL: 'leave', HL: 'leave', LOP: 'leave', CO: 'leave', PERM: 'permission', OD: 'duty', WFH: 'wfh', HOL: 'holiday', P: 'present', A: 'absent' };

/** One state per person. A check-in row decides first, then a mark, then Sunday (Holiday) or Not checked in. */
export function todayState({ mark, check, sunday }) {
  if (check) {
    if (check.auto_out) return 'auto';
    const s = stage(check);
    return s === 'lunch' ? 'lunch' : s === 'done' ? 'out' : 'in';
  }
  if (mark) return MARK[mark] ?? `mark:${mark}`;
  return sunday ? 'holiday' : 'notIn';
}

/** The heading for a state key, including unknown mark codes ("Marked: XYZ"). */
export const labelOf = (key) => (key.startsWith('mark:') ? `Marked: ${key.slice(5)}` : LABEL[key]);

const rank = (k) => (k === 'notIn' ? Infinity : STATES.includes(k) ? STATES.indexOf(k) : STATES.length);

/** { state: [person, ...] } for every state that has someone, in display order. marks: employee id -> code; checks: employee id -> row. */
export function groupToday(people, marks, checks, sunday) {
  const groups = {};
  for (const p of people) (groups[todayState({ mark: marks.get(p.id), check: checks.get(p.id), sunday })] ??= []).push(p);
  return Object.fromEntries(Object.entries(groups).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)));
}
