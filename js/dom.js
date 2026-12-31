// DOM helpers shared by every section. Untrusted text only enters through text nodes and textContent, never innerHTML.
import { indiaDate, showTime } from './hours.js';
import { mapsUrl, accuracyText } from './geo.js';
export const $ = (sel, root = document) => root.querySelector(sel);

// el('td', { class: 'x', onclick: fn }, 'text', otherNode). Properties are set when the element has them, else attributes.
export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n) n[k] = v;
    else if (v != null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((k) => k != null && k !== false));
  return n;
}

export const ROLES = { hr: 'HR', supervisor: 'Supervisor', employee: 'Employee' };

// ---- messages (live regions live in index.html) ----
const ERRORS = {
  not_registered: 'Your Google account is not registered. Contact HR.',
  inactive: 'Your account is deactivated. Contact HR.',
  forbidden: "You don't have permission for this.",
  rate_limited: 'Too many requests. Wait a minute and try again.',
  too_many_rows: 'Too many rows in one save.',
  range_too_large: 'Pick a range of 12 months or less.',
  wfh_not_allowed: 'WFH is not allowed for this employee.',
  last_hr: 'At least one HR must stay active.',
  checkin_closed: 'Check-in is not allowed for you.',
  use_app: 'Check in on the Android app. If you have no Android phone, ask HR to allow the website for you.',
  not_employed: 'You can check in only between your joining date and your last working day.',
  owner_only: 'Only an owner can change HR accounts or owners.',
  lunch_taken: 'You have already taken your lunch today.', // the server still raises these until check-in v2 removes lunch
  not_on_lunch: 'Your lunch has not started.',
  lunch_running: 'End your lunch first.',
  last_owner: 'There must always be at least one owner. Make someone else an owner first.',
  not_linked: 'This person has not signed in yet. Ask them to sign in once with their Google account, then try again.',
  unknown_department: 'Pick a department from the list. HR can add departments on the Departments screen.',
  unknown_code: 'Unknown status code.',
  duplicate: 'Email or employee code already exists.',
  invalid_input: 'Invalid input.',
  rules_past: 'A work-hour change must take effect today or later. Pick a later date.',
  already_decided: 'Someone has already decided this request.',
  date_locked: 'Supervisors can only mark the last 7 days. Ask HR for older dates.',
  already_checked_in: 'You have already checked in today.',
  not_checked_in: 'Check in first.',
  already_checked_out: 'You have already checked out today.',
  captcha_failed: 'The security check was not accepted. Please try again.',
  out_of_zone: 'You are not at the office or work site. Please go there to check in.',
  location_unclear: 'Your location is not clear. Turn on location, go outside or near a window, and try again.',
  overlap: 'You already have a waiting or approved request of this kind for one of these days.',
  sunday_closed: 'Admin staff cannot check in on a Sunday, and a check-in cannot be added for one.', // the card says "Today is Sunday, a holiday. Check-in is not available."
  no_comp_off: 'You do not have enough comp-off days for this.',
  code_not_allowed: 'Supervisors can mark only P, A and OD. Ask HR for leave and other codes.',
  day_marked: 'This day already has another mark. HR can change it first.',
  el_not_allowed: 'Earned leave (EL) is for admin staff and supervisors only.',
  el_locked: 'Earned leave (EL) starts the day after your first work anniversary.',
  no_balance: 'You do not have enough leave left for this. Ask HR, or choose another leave type.',
  permission_too_long: 'For more than 2 hours, ask for a half-day leave.',
  off_day: 'That day is a Sunday or a company holiday. Only HR changes marks for those days, and OD or a permission cannot be asked or approved for them.',
  overtime_outside: 'Overtime must start at 6:30 PM or later.',
  code_wrong: "That code isn't right. Check the email and try again.", // zone delete (Spec O13)
  code_tries: 'Too many wrong tries. Ask for a new code.',
  code_expired: 'This code has expired or was replaced. Ask for a new code.',
  mail_cap: 'The app has sent all the emails it can today. Try again tomorrow, or switch the zone off for now.',
};
export const errorText = (e) =>
  typeof e === 'string' ? e : (ERRORS[e?.code] ?? 'Something went wrong. Check your connection, reload the page and try again.');

export const clearMsg = () => {
  $('#alert').textContent = '';
  $('#status').textContent = '';
  delete $('#status').dataset.kind;
};
// kind 'info' styles a neutral note ("nothing to do"); the default styles a success.
export const say = (text, kind) => {
  clearMsg();
  if (kind) $('#status').dataset.kind = kind;
  $('#status').textContent = text;
};
export const fail = (e) => {
  clearMsg();
  if (typeof e !== 'string' && !ERRORS[e?.code]) console.error(e);
  $('#alert').textContent = errorText(e);
};

// ---- actions ----
// Run an async action: ignore re-entry while it is busy, show a failure in the alert region, resolve to undefined on failure.
export async function run(fn, host) {
  if (host?.getAttribute('aria-busy') === 'true') return;
  host?.setAttribute('aria-busy', 'true');
  clearMsg();
  try {
    return await fn();
  } catch (e) {
    fail(e);
  } finally {
    host?.removeAttribute('aria-busy');
  }
}

// aria-disabled (not disabled) keeps keyboard focus on the button.
export const off = (btn, yes) => (yes ? btn.setAttribute('aria-disabled', 'true') : btn.removeAttribute('aria-disabled'));
export const isOff = (btn) => btn.getAttribute('aria-disabled') === 'true';
export const on = (btn, fn) =>
  btn.addEventListener('click', () => {
    if (!isOff(btn)) fn();
  });

// Export buttons stay inert for 10 s after each use.
export function onExport(btn, fn) {
  btn.addEventListener('click', () => {
    if (isOff(btn)) return say('Please wait a few seconds before exporting again.', 'info');
    off(btn, true);
    setTimeout(() => off(btn, false), 10000);
    run(fn);
  });
}

// The only file builder. CSV gets a UTF-8 BOM so Excel reads accents correctly; the .xlsx bytes come from xlsx.js.
function save(name, parts, type) {
  const url = URL.createObjectURL(new Blob(parts, { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const download = (name, csv) => save(name, ['\uFEFF', csv], 'text/csv;charset=utf-8');
export const downloadXlsx = (name, bytes) => save(name, [bytes], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

// Each call to stamp() starts a request; the returned check says whether it is still the newest (drops stale responses).
export const stamp = () => {
  let n = 0;
  return () => {
    const mine = ++n;
    return () => mine === n;
  };
};

// "View on Google Maps" for a point: a new tab, no opener. The address comes only from mapsUrl (finite numbers on the globe), never from text.
// It builds the anchor by hand: the el() helper never takes an address. '' when the numbers are not usable. `who` names the place or person for a screen reader.
export function mapsLink(lat, lng, who) {
  const href = mapsUrl(lat, lng);
  if (!href) return '';
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.setAttribute('aria-label', `View on Google Maps: ${who} (opens in a new tab)`); // the visible words first (WCAG 2.5.3)
  a.textContent = 'View on Google Maps';
  return a;
}

// The saved check-in position next to a time: the link and "±N m". Nothing when the position is absent (only HR receives it).
export function positionBits(lat, lng, acc, who) {
  const link = mapsLink(lat, lng, who);
  return link ? [link, ...(accuracyText(acc) ? [` ${accuracyText(acc)}`] : [])] : [];
}

// Replace a <select>'s options with [value, text] pairs; keep `value` selected when it is still offered.
export function fill(sel, items, value) {
  sel.replaceChildren(...items.map(([v, t]) => el('option', { value: v }, t)));
  if (value !== undefined && items.some(([v]) => v === value)) sel.value = value;
}

// ---- status colour families: ONE mapping, used by chips, calendar, legend, reports and the status picker ----
export const FAMILIES = { green: 'Present', red: 'Absent', amber: 'Leave', violet: 'Permission', blue: 'Comp-off', gray: 'Holiday' };
const FAMILY_OF = { P: 'green', WFH: 'green', OD: 'green', A: 'red', LOP: 'red', CL: 'amber', SL: 'amber', HL: 'amber', PERM: 'violet', CO: 'blue', HOL: 'gray' };
// A code HR added later falls back on what it does: comp-off blue, present green, half amber, otherwise gray.
export const family = (code, c) =>
  FAMILY_OF[code] ?? (c?.is_comp_off ? 'blue' : Number(c?.present_value) >= 1 ? 'green' : Number(c?.present_value) > 0 ? 'amber' : 'gray');

// Coloured code badge; colour is only a hint, the code letters always show.
export const chip = (code, c) => el('span', { class: 'chip', 'data-fam': family(code, c) }, code);

// Avatar letters: first letters of the first two words of a name.
export const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();

// One-sentence empty state for a table body.
export const emptyRow = (cols, text) => el('tr', { class: 'empty' }, el('td', { colspan: cols }, text));

// ---- dates: always 'YYYY-MM-DD' strings, parsed as UTC so the viewer's zone never shifts a day ----
const utc = (d) => new Date(`${d}T00:00:00Z`);
export const today = () => indiaDate(); // the India date, so a phone set to another zone still shows the working day
export const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(utc(s).getTime());
export const addDays = (d, n) => new Date(utc(d).getTime() + n * 864e5).toISOString().slice(0, 10);
export const monthRange = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return [`${ym}-01`, `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`];
};
export const days = (ym) => {
  const [from, to] = monthRange(ym);
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
export const monthName = (ym) => utc(`${ym}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const fmtDate = (d) => utc(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const weekday = (d) => utc(d).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
export const fmtTime = (ts) => `${fmtDate(indiaDate(new Date(ts)))}, ${showTime(ts)}`; // a date and a 12-hour India time, for stamps
