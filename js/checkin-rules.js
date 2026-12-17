// What the check-in card says on a Sunday or a company holiday. Pure. The server decides (check_in refuses staff on a Sunday with sunday_closed).
import { isSunday, isOffDay } from './report.js';

export const SUNDAY_CLOSED = 'Today is Sunday, a holiday. Check-in is not available.';
export const HOLIDAY_WORK = 'Today is a holiday. Your work today goes to HR for approval.';

/**
 * worker: 'staff' or 'labour' (missing = staff, the default). Returns { closed, note }:
 * staff on a Sunday cannot check in; labour on a Sunday, and anyone on a company holiday, check in and the work goes to HR.
 */
export function holidayCard({ date, holidays = new Set(), worker = 'staff' }) {
  if (isSunday(date) && worker !== 'labour') return { closed: true, note: SUNDAY_CLOSED };
  if (isOffDay(date, holidays)) return { closed: false, note: HOLIDAY_WORK };
  return { closed: false, note: '' };
}
