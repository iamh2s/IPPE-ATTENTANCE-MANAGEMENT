// Departments: the controlled list (get_departments: [{ id, name, active }]). Pure. The server checks everything again.
import { HIDDEN } from './corrections.js';

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** '' when the name can be saved. list: the current departments; selfId: the one being renamed. */
export function departmentProblem(name, list, selfId = null) {
  const n = name.trim();
  if (!n) return 'Type the department name.';
  if (n.length > 100) return 'Keep the name within 100 characters.';
  if (HIDDEN.test(name)) return 'Use plain text for the name: no line breaks or hidden characters.';
  if (/^[=+\-@]/.test(n)) return 'The name cannot start with = + - or @ (it would run as a formula in a spreadsheet).';
  if (list.some((d) => d.id !== selfId && same(d.name, n))) return 'That department is already on the list.';
  return '';
}

/** Options for a department picker: [['', 'None'], [name, name]...]. Only active ones, plus the person's current one even if switched off. */
export function pickerItems(list, current = '') {
  const items = list.filter((d) => d.active || same(d.name, current)).map((d) => [d.name, d.active ? d.name : `${d.name} (off)`]);
  return [['', 'None'], ...items.sort((a, b) => a[0].localeCompare(b[0]))];
}

/** Names for a filter: the whole list (people may still be in a switched-off one); before the list is read, the names people have. */
export const filterNames = (list, people) => (list ? list.map((d) => d.name) : [...new Set(people.map((p) => p.department).filter(Boolean))]).sort((a, b) => a.localeCompare(b));

/** The list's own spelling of a department name typed in any case; null when it is not on the list or switched off (a person's current department is exempt: the server checks only a change). */
export function canonical(list, name, current = '') {
  const d = list.find((x) => same(x.name, name));
  if (d && d.active) return d.name;
  return current && same(current, name) ? current : null;
}
