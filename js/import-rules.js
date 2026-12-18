// People import: what the preview checks before anything is sent. The server (import_employees) checks everything again.
// Pure: no DOM, no network. rows are text cells (from xlsx-read.js or parseCsv); people is state.profiles.
import { serialToDate } from './xlsx-read.js';
import { HIDDEN } from './corrections.js';
import { canonical } from './departments-rules.js';

export const MAX_ROWS = 1000;
const FIELDS = {
  emp_code: ['empcode', 'employeecode', 'code', 'empid', 'employeeid'],
  full_name: ['fullname', 'name', 'employeename'],
  email: ['email', 'emailid', 'googleemail', 'gmail', 'googleaccount'],
  department: ['department', 'dept'],
  phone: ['phone', 'phonenumber', 'mobile', 'mobilenumber'],
  doj: ['doj', 'dateofjoining', 'joiningdate', 'joindate'],
  wfh: ['wfh', 'wfheligible', 'wfhallowed', 'workfromhome'],
  worker_type: ['workertype', 'type', 'category', 'employeetype', 'typeofwork'],
};
const IN_PEOPLE = ['role', 'supervisor', 'active', 'team']; // never changed by an import
const LABEL = { emp_code: 'Employee code', full_name: 'Name', email: 'Email', department: 'Department', phone: 'Phone', doj: 'Date of joining', wfh_eligible: 'Work from home', worker_type: 'Worker type' };
const NAME = { staff: 'Admin', labour: 'Labour' }; // 'Admin' is how 'staff' is shown; the file may say either
const norm = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, '');

const dayOk = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/** A date cell as 'YYYY-MM-DD': ISO, day-first with - / or ., or an Excel serial (4 to 6 digits). '' when it is none of these. */
export function parseDay(v, date1904 = false) {
  const t = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  let [y, mo, d] = m ? [+m[1], +m[2], +m[3]] : [];
  if (!m && (m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t))) [d, mo, y] = [+m[1], +m[2], +m[3]];
  if (m) return dayOk(y, mo, d) ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '';
  return /^\d{4,6}$/.test(t) ? serialToDate(t, date1904) : '';
}

/** CSV text -> rows of cells (RFC 4180: quoted cells may hold commas, quotes and line breaks). A leading BOM is dropped. */
export function parseCsv(text) {
  const src = text.replace(/^\u{FEFF}/u, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

/**
 * departments: the list ([{ name, active }]) a department must be on, or null when it could not be read (the server still checks);
 * owner: false when HR is not an owner, so a change to an HR person is refused here (the server refuses it too).
 * Returns { problem } when the file cannot be read as a people list, else
 * { items: [{ row, status: 'new'|'changed'|'unchanged'|'error', errors, changes: [{field, from, to}], notes, payload, cells }],
 *   counts, ignored, inPeople, payload (new and changed rows only), canSave }.
 */
export function checkImport({ rows, people, today, formulas = [], date1904 = false, departments = null, owner = true }) {
  let head = -1;
  let col = {};
  for (let y = 0; y < Math.min(rows.length, 10) && head < 0; y++) {
    const found = {};
    (rows[y] ?? []).forEach((h, x) => {
      const k = Object.keys(FIELDS).find((f) => norm(h) === f.replace('_', '') || FIELDS[f].includes(norm(h)));
      if (k && !(k in found)) found[k] = x;
    });
    if ('emp_code' in found && 'email' in found) { head = y; col = found; }
  }
  if (head < 0) {
    const have = new Set(rows.slice(0, 10).flat().map(norm));
    const missing = ['emp_code', 'full_name', 'email'].filter((f) => ![f.replace('_', ''), ...FIELDS[f]].some((a) => have.has(a)));
    return { problem: `The file needs the columns ${(missing.length ? missing : ['emp_code', 'email']).join(', ')} in a header row.` };
  }
  if (!('full_name' in col)) return { problem: 'The file needs the columns full_name in a header row.' };

  const used = new Set(Object.values(col));
  const ignored = [], inPeople = [];
  rows[head].forEach((h, x) => {
    if (used.has(x) || !String(h).trim()) return;
    (IN_PEOPLE.includes(norm(h)) ? inPeople : ignored).push(String(h).trim());
  });

  const body = [];
  for (let y = head + 1; y < rows.length; y++) if ((rows[y] ?? []).some((c) => String(c).trim() !== '')) body.push(y);
  if (body.length > MAX_ROWS) return { problem: `The file has ${body.length} rows. The limit is 1,000 at a time.` };
  if (!body.length) return { problem: 'The file has no people in it.' };

  const byCode = new Map(people.map((p) => [p.emp_code.toLowerCase(), p]));
  const byEmail = new Map(people.map((p) => [p.email.toLowerCase(), p]));
  const get = (r, f) => String(rows[r][col[f]] ?? '').trim();
  const limit = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  const seenCode = new Map(), seenEmail = new Map();

  const items = body.map((y) => {
    const errors = [], notes = [], changes = [];
    const code = get(y, 'emp_code'), email = get(y, 'email').toLowerCase();
    const name = 'full_name' in col ? get(y, 'full_name') : '';
    const dept = 'department' in col ? get(y, 'department') : '';
    const phone = 'phone' in col ? get(y, 'phone') : '';
    const dojRaw = 'doj' in col ? get(y, 'doj') : '';
    const wfhRaw = 'wfh' in col ? get(y, 'wfh') : '';
    const typeRaw = 'worker_type' in col ? get(y, 'worker_type') : '';
    for (const f of formulas) if (new RegExp(`^[A-Z]+${y + 1}$`).test(f)) errors.push(`${f} is a formula: copy the column and use Paste Values.`);

    const plain = (label, v) => { if (HIDDEN.test(v)) errors.push(`${label} has hidden or control characters. Retype it as plain text.`); };
    if (!code) errors.push('The employee code is empty.');
    else if (code.length > 20) errors.push('The employee code is longer than 20 characters.');
    plain('Employee code', code);
    const existing = byCode.get(code.toLowerCase());
    if (!existing && !name) errors.push('A new person needs a name.');
    if (name.length > 100) errors.push('The name is longer than 100 characters.');
    plain('Name', name);
    if (dept.length > 100) errors.push('The department is longer than 100 characters.');
    plain('Department', dept);
    for (const [label, v] of [['name', name], ['department', dept]]) if (/^[=+\-@]/.test(v)) errors.push(`The ${label} cannot start with = + - or @ (it would run as a formula in a spreadsheet).`);
    if (!email) errors.push('The email is empty.');
    else if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push(`The email "${email.slice(0, 40)}" does not look like name@domain.`);
    if (phone) {
      const digits = phone.replace(/\D/g, '').length;
      if (!/^\+?[0-9() \-]{5,20}$/.test(phone) || digits < 5 || digits > 15) errors.push(`The phone number "${phone.slice(0, 25)}" is not valid (5 to 15 digits).`);
    }
    let doj = '';
    if (dojRaw) {
      doj = parseDay(dojRaw, date1904);
      if (!doj || doj < '1950-01-01' || doj > limit) errors.push(`The date of joining "${dojRaw.slice(0, 20)}" is not a date from 1950 to a year from now.`);
    }
    let wfh = null;
    if (wfhRaw) {
      if (/^(yes|y|true|1)$/i.test(wfhRaw)) wfh = true;
      else if (/^(no|n|false|0)$/i.test(wfhRaw)) wfh = false;
      else errors.push(`The WFH cell "${wfhRaw.slice(0, 20)}" should be yes or no.`);
    }
    let type = ''; // blank keeps an existing person's type; a new person becomes Admin ('staff') on the server
    if (typeRaw) {
      if (/^(admin|staff)$/i.test(typeRaw)) type = 'staff';
      else if (/^(labou?r)$/i.test(typeRaw)) type = 'labour';
      else errors.push(`The worker type "${typeRaw.slice(0, 20)}" should be Admin or Labour.`);
    }
    let deptName = dept; // the list's own spelling
    if (dept && departments && !errors.length) {
      deptName = canonical(departments, dept, byCode.get(code.toLowerCase())?.department ?? '');
      if (deptName === null) { errors.push(`The department "${dept.slice(0, 40)}" is not on the list. Add it on the Departments screen first.`); deptName = dept; }
    }
    const dupCode = seenCode.get(code.toLowerCase()), dupEmail = seenEmail.get(email);
    if (code) seenCode.set(code.toLowerCase(), [...(dupCode ?? []), y]);
    if (email) seenEmail.set(email, [...(dupEmail ?? []), y]);

    if (existing) {
      if (email && email !== existing.email.toLowerCase()) errors.push(`The email differs from the one in People (${existing.email}). Change it in People, not here.`);
      if (!existing.active) notes.push('Inactive: the details are updated, the person stays inactive.');
    } else if (email && byEmail.has(email)) errors.push(`This email is already used by employee code ${byEmail.get(email).emp_code}.`);

    const diff = (key, from, to) => { if (to !== '' && to !== null && String(from ?? '') !== String(to)) changes.push({ field: LABEL[key], from: from === false ? 'No' : from === true ? 'Yes' : String(from ?? ''), to: to === false ? 'No' : to === true ? 'Yes' : String(to) }); };
    if (existing && !errors.length) {
      diff('full_name', existing.full_name, name); diff('department', existing.department, deptName); diff('phone', existing.phone, phone);
      diff('doj', existing.doj, doj); diff('wfh_eligible', existing.wfh_eligible, wfh);
      diff('worker_type', NAME[existing.worker_type ?? 'staff'], NAME[type] ?? '');
    }
    if (existing && !owner && existing.role === 'hr' && changes.length) errors.push('Only an owner can change an HR account.');
    const payload = { row: y + 1, emp_code: code, full_name: name, email, department: deptName, phone, doj, wfh_eligible: wfh, worker_type: type };
    return { row: y + 1, code, name, email, errors, notes, changes, payload, existing: !!existing, status: errors.length ? 'error' : existing ? (changes.length ? 'changed' : 'unchanged') : 'new' };
  });

  // the same code or email twice makes every row that uses it an error
  for (const [kind, seen] of [['employee code', seenCode], ['email', seenEmail]]) {
    for (const [v, ys] of seen) {
      if (ys.length < 2) continue;
      for (const it of items) if (ys.includes(it.row - 1)) { it.errors.push(`The ${kind} ${v} is in the file twice (rows ${ys.map((y) => y + 1).join(' and ')}).`); it.status = 'error'; }
    }
  }
  const counts = { new: 0, changed: 0, unchanged: 0, error: 0 };
  for (const it of items) counts[it.status]++;
  const payload = items.filter((i) => i.status === 'new' || i.status === 'changed').map((i) => i.payload);
  return { items, counts, ignored, inPeople, payload, canSave: counts.error === 0 && payload.length > 0 };
}
