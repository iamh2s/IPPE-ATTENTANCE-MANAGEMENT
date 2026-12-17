// Holidays: the pure rules. The server checks everything again; this only saves a round trip and tells people what to fix.
import { HIDDEN } from './corrections.js';
export { isOffDay } from './report.js'; // a Sunday or a company holiday: the one test for "not a normal working day"

export const NAME_MAX = 60;
export const BACK_DAYS = 366; // upsert_holiday: how far back a date may be
export const AHEAD_DAYS = 731; // and how far ahead

// A real calendar day written YYYY-MM-DD: Date turns 2026-02-30 into March, so compare after the round trip.
const realDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const days = (a, b) => (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5;

export function holidayProblem({ date, name, today }) {
  if (!realDay(date)) return 'Pick the date of the holiday.';
  if (days(date, today) < -BACK_DAYS || days(date, today) > AHEAD_DAYS) return 'Pick a date from one year ago to two years ahead.';
  const n = name.trim();
  if (!n) return 'Write the name of the holiday.';
  if (n.length > NAME_MAX) return `Keep the name within ${NAME_MAX} characters.`;
  if (HIDDEN.test(name)) return 'Use plain text for the name: no line breaks or hidden characters.';
  return '';
}

// names: a Map of 'YYYY-MM-DD' to the holiday's name. '' when the day is not a listed holiday.
export const holidayName = (date, names = new Map()) => names.get(date) ?? '';

/** Said when HR is about to delete a holiday for today or a past day that is not a Sunday: the server undoes what adding it did. '' otherwise. */
export const deleteWarning = (date, today) =>
  date <= today && new Date(`${date}T00:00:00Z`).getUTCDay() !== 0
    ? 'Deleting a holiday for today or a past day undoes it: automatic holiday marks go back to the check-in\'s P, the automatic A, or no mark, and waiting holiday-work requests are closed.'
    : '';
