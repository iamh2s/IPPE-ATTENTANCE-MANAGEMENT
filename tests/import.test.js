// js/import-rules.js: what the People import preview checks (the server checks everything again).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkImport, parseCsv, parseDay } from '../js/import-rules.js';

const TODAY = '2026-12-17';
const H = ['emp_code', 'full_name', 'email', 'department', 'phone', 'doj', 'wfh'];
const person = (o = {}) => ({ id: 'p1', emp_code: '1001', full_name: 'Asha Rao', email: 'asha@gmail.com', department: 'Stores', phone: '9840012345', doj: '2020-04-03', wfh_eligible: false, active: true, ...o });
const run = (rows, people = [], o = {}) => checkImport({ rows: [H, ...rows], people, today: TODAY, ...o });
const one = (row, people) => run([row], people).items[0];

test('IM-01 a good new row is "new" and its payload carries only the listed keys, lowercased email, blanks as blanks', () => {
  const it = one(['1002', ' Ravi Kumar ', 'Ravi@Gmail.com', '', '', '', '']);
  assert.equal(it.status, 'new');
  assert.deepEqual(it.payload, { row: 2, emp_code: '1002', full_name: 'Ravi Kumar', email: 'ravi@gmail.com', department: '', phone: '', doj: '', wfh_eligible: null, worker_type: '' });
});

test('IM-02 columns: matched ignoring case, spaces and underscores; unknown ones are listed; role, supervisor, active say "set this in People"', () => {
  const r = checkImport({ rows: [['Emp Code', 'Full Name', 'E-mail', 'Date of Joining', 'Role', 'Shoe size'], ['1', 'A B', 'a@gmail.com', '03-04-2026', 'hr', '9']], people: [], today: TODAY });
  assert.equal(r.problem, undefined);
  assert.equal(r.items[0].payload.doj, '2026-04-03');
  assert.deepEqual(r.ignored, ['Shoe size']);
  assert.deepEqual(r.inPeople, ['Role']);
  assert.equal('role' in r.items[0].payload, false);
});

test('IM-03 a missing required column stops the import with its name; the header row may follow a title row', () => {
  assert.match(checkImport({ rows: [['emp_code', 'full_name'], ['1', 'A']], people: [], today: TODAY }).problem, /email/);
  const r = checkImport({ rows: [['IPPE people', ''], ...[H, ['1', 'A B', 'a@gmail.com', '', '', '', '']]], people: [], today: TODAY });
  assert.equal(r.items[0].payload.row, 3);
});

test('IM-04 text rules: required cells, lengths, hidden characters, email shape', () => {
  assert.match(one(['', 'A', 'a@gmail.com']).errors.join(), /employee code/i);
  assert.match(one(['x'.repeat(21), 'A', 'a@gmail.com']).errors.join(), /20/);
  assert.match(one(['1', 'A'.repeat(101), 'a@gmail.com']).errors.join(), /100/);
  assert.match(one(['1', 'A\u200Bb', 'a@gmail.com']).errors.join(), /hidden|plain/i);
  assert.match(one(['1', 'A', 'not-an-email']).errors.join(), /email/i);
  assert.match(one(['1', '', 'a@gmail.com']).errors.join(), /name/i); // a new person needs a name
  assert.equal(one(['1', 'தமிழ் हिन्दी', 'a@gmail.com']).status, 'new');
});

test('IM-05 a name or department starting with = + - or @ is refused (it would run as a formula in a CSV)', () => {
  for (const c of ['=', '+', '-', '@']) {
    assert.match(one(['1', c + 'cmd', 'a@gmail.com']).errors.join(), /start with/);
    assert.match(one(['1', 'A', 'a@gmail.com', c + 'x']).errors.join(), /start with/);
  }
});

test('IM-06 phone: 5 to 20 characters, 5 to 15 digits, digits + ( ) - and space only', () => {
  assert.equal(one(['1', 'A', 'a@gmail.com', '', '+91 (984) 001-2345']).status, 'new');
  assert.match(one(['1', 'A', 'a@gmail.com', '', '1234']).errors.join(), /phone/i);
  assert.match(one(['1', 'A', 'a@gmail.com', '', '98400x2345']).errors.join(), /phone/i);
  assert.match(one(['1', 'A', 'a@gmail.com', '', '1234567890123456']).errors.join(), /phone/i);
});

test('IM-07 date of joining: ISO, day-first with - or /, an Excel serial; 1950 to a year ahead; real dates only', () => {
  const d = (v) => one(['1', 'A', 'a@gmail.com', '', '', v]);
  assert.equal(d('2026-04-03').payload.doj, '2026-04-03');
  assert.equal(d('03-04-2026').payload.doj, '2026-04-03');
  assert.equal(d('3/4/2026').payload.doj, '2026-04-03');
  assert.equal(d('45000').payload.doj, '2023-03-15');
  for (const bad of ['1949-12-31', '2027-12-18', '31-02-2026', 'soon', '2026-13-01']) assert.match(d(bad).errors.join(), /joining/i, bad);
  assert.equal(d('2027-12-17').status, 'new');
  assert.equal(parseDay('03/04/2026'), '2026-04-03');
  assert.equal(parseDay('43000', true), '2021-09-23');
});

test('IM-08 wfh: yes or no in any case; blank keeps; anything else is an error', () => {
  const w = (v) => one(['1', 'A', 'a@gmail.com', '', '', '', v]);
  assert.equal(w('Yes').payload.wfh_eligible, true);
  assert.equal(w('no').payload.wfh_eligible, false);
  assert.equal(w('').payload.wfh_eligible, null);
  assert.match(w('maybe').errors.join(), /wfh/i);
});

test('IM-09 the same code or email twice in the file makes both rows errors', () => {
  const r = run([['1', 'A', 'a@gmail.com'], ['1', 'B', 'b@gmail.com'], ['2', 'C', 'c@gmail.com'], ['3', 'D', 'C@gmail.com']]);
  assert.deepEqual(r.items.map((i) => i.status), ['error', 'error', 'error', 'error']);
  assert.match(r.items[0].errors.join(), /twice/);
});

test('IM-10 an existing person: unchanged, or changed with old to new; blank cells keep the stored value', () => {
  const same = one(['1001', 'Asha Rao', 'asha@gmail.com', 'Stores', '9840012345', '2020-04-03', 'no'], [person()]);
  assert.equal(same.status, 'unchanged');
  const ch = one(['1001', 'Asha R', 'asha@gmail.com', '', '', '', ''], [person()]);
  assert.equal(ch.status, 'changed');
  assert.deepEqual(ch.changes, [{ field: 'Name', from: 'Asha Rao', to: 'Asha R' }]);
});

test('IM-11 an email change for an existing code is refused; an email used under another code is an error naming that code', () => {
  assert.match(one(['1001', 'Asha Rao', 'new@gmail.com'], [person()]).errors.join(), /People/);
  const e = one(['1002', 'Ravi', 'asha@gmail.com'], [person()]);
  assert.equal(e.status, 'error');
  assert.match(e.errors.join(), /1001/);
});

test('IM-12 an inactive person is updated but the preview says they stay inactive; codes match ignoring case', () => {
  const it = one(['ab1', 'Asha Rao 2', 'asha@gmail.com'], [person({ emp_code: 'AB1', active: false })]);
  assert.equal(it.status, 'changed');
  assert.match(it.notes.join(), /inactive/i);
});

test('IM-13 formula cells are row errors naming the cell; an empty row is skipped; over 1,000 rows stops', () => {
  const r = run([['1', 'A', 'a@gmail.com'], ['', '', '', '', '', '', ''], ['2', 'B', 'b@gmail.com']], [], { formulas: ['B4'] });
  assert.equal(r.items.length, 2);
  assert.match(r.items[1].errors.join(), /B4 is a formula/);
  const many = checkImport({ rows: [H, ...Array.from({ length: 1001 }, (_, i) => [String(i), 'A', `a${i}@gmail.com`])], people: [], today: TODAY });
  assert.match(many.problem, /1,000/);
});

test('IM-14 counts and the Save list: nothing to save while any row has an error', () => {
  const r = run([['1', 'A', 'a@gmail.com'], ['2', 'B', 'bad']]);
  assert.deepEqual(r.counts, { new: 1, changed: 0, unchanged: 0, error: 1 });
  assert.equal(r.canSave, false);
  const ok = run([['1', 'A', 'a@gmail.com'], ['1001', 'Asha Rao', 'asha@gmail.com']], [person()]);
  assert.equal(ok.canSave, true);
  assert.equal(ok.payload.length, 1); // only new and changed rows are sent
  assert.equal(ok.payload[0].emp_code, '1');
});

test('IM-15 CSV: quotes, commas and newlines inside quotes, a BOM, CRLF', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x, y","he said ""hi"""\r\n\r\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
  assert.deepEqual(parseCsv('a,b\n"line1\nline2",2'), [['a', 'b'], ['line1\nline2', '2']]);
});

const HT = [...H, 'worker type'];
const typed = (cells, people = []) => checkImport({ rows: [HT, cells], people, today: TODAY }).items[0];

test('IM-20 worker type: Staff or Labour in any case (also "type", "category"); the payload carries staff or labour', () => {
  assert.equal(typed(['1', 'A B', 'a@gmail.com', '', '', '', '', 'LABOUR']).payload.worker_type, 'labour');
  assert.equal(typed(['1', 'A B', 'a@gmail.com', '', '', '', '', ' staff ']).payload.worker_type, 'staff');
  assert.equal(typed(['1', 'A B', 'a@gmail.com', '', '', '', '', 'Labor']).payload.worker_type, 'labour');
  for (const head of ['Type', 'Category', 'Worker Type', 'worker_type']) {
    const r = checkImport({ rows: [['emp_code', 'full_name', 'email', head], ['1', 'A B', 'a@gmail.com', 'labour']], people: [], today: TODAY });
    assert.equal(r.items[0].payload.worker_type, 'labour', head);
    assert.deepEqual(r.ignored, []);
  }
});

test('IM-21 a blank cell, or no such column, sends a blank: an existing person is unchanged, a new one becomes Staff on the server', () => {
  assert.equal(typed(['1', 'A B', 'a@gmail.com', '', '', '', '', '']).payload.worker_type, '');
  assert.equal(one(['1', 'A B', 'a@gmail.com', '', '', '', '']).payload.worker_type, '');
  const it = typed(['1001', 'Asha Rao', 'asha@gmail.com', 'Stores', '9840012345', '2020-04-03', 'no', ''], [person({ worker_type: 'labour' })]);
  assert.equal(it.status, 'unchanged');
});

test('IM-22 the preview shows a worker type change, and a wrong word is an error naming it', () => {
  const it = typed(['1001', 'Asha Rao', 'asha@gmail.com', 'Stores', '9840012345', '2020-04-03', 'no', 'Labour'], [person({ worker_type: 'staff' })]);
  assert.equal(it.status, 'changed');
  assert.deepEqual(it.changes, [{ field: 'Worker type', from: 'Admin', to: 'Labour' }]);
  const bad = typed(['1', 'A B', 'a@gmail.com', '', '', '', '', 'contract']);
  assert.equal(bad.status, 'error');
  assert.match(bad.errors[0], /worker type "contract" should be Admin or Labour/);
  const same = typed(['1001', 'Asha Rao', 'asha@gmail.com', 'Stores', '9840012345', '2020-04-03', 'no', 'staff'], [person()]);
  assert.equal(same.status, 'unchanged', 'a person with no stored type counts as Admin; the old word Staff is accepted');
});

// Update #2: departments from the list, Admin/Staff, and owner-managed HR rows
const DEPTS = [{ id: 1, name: 'IT', active: true }, { id: 2, name: 'Logistics', active: true }, { id: 3, name: 'Old', active: false }];
const withDepts = (cells, people = [], extra = {}) => checkImport({ rows: [HT, cells], people, today: TODAY, ...extra }).items[0];

test('IM-30 a department must be on the list: unknown is a row error that says where to add it; the list\'s spelling is sent', () => {
  const bad = withDepts(['9', 'A B', 'a@gmail.com', 'Stores', '', '', '', ''], [], { departments: DEPTS });
  assert.equal(bad.status, 'error');
  assert.match(bad.errors[0], /not on the list\. Add it on the Departments screen first/);
  const ok = withDepts(['9', 'A B', 'a@gmail.com', 'logistics', '', '', '', ''], [], { departments: DEPTS });
  assert.equal(ok.status, 'new');
  assert.equal(ok.payload.department, 'Logistics');
  assert.equal(withDepts(['9', 'A B', 'a@gmail.com', 'Old', '', '', '', ''], [], { departments: DEPTS }).status, 'error', 'a switched-off department cannot be picked');
});

test('IM-31 a person already in a switched-off department keeps it; without the list nothing is checked here', () => {
  const stay = withDepts(['1001', 'Asha Rao', 'asha@gmail.com', 'Old', '9840012345', '2020-04-03', 'no', ''], [person({ department: 'Old' })], { departments: DEPTS });
  assert.notEqual(stay.status, 'error');
  assert.equal(withDepts(['9', 'A B', 'a@gmail.com', 'Stores', '', '', '', '']).status, 'new');
});

test('IM-32 the worker type column takes Admin and the old Staff, both stored as staff', () => {
  for (const w of ['Admin', 'admin', 'Staff']) assert.equal(withDepts(['9', 'A B', 'a@gmail.com', '', '', '', '', w]).payload.worker_type, 'staff');
});

test('IM-33 HR who is not an owner cannot change an HR person by import; an unchanged HR row passes', () => {
  const hr = person({ role: 'hr' });
  const changed = withDepts(['1001', 'Asha Rao', 'asha@gmail.com', 'Stores', '9840012345', '2020-04-03', 'no', 'Labour'], [hr], { owner: false });
  assert.equal(changed.status, 'error');
  assert.match(changed.errors[0], /Only an owner can change an HR account/);
  assert.equal(withDepts(['1001', 'Asha Rao', 'asha@gmail.com', 'Stores', '9840012345', '2020-04-03', 'no', ''], [hr], { owner: false }).status, 'unchanged');
  assert.equal(withDepts(['1001', 'Asha Rao', 'asha@gmail.com', 'Stores', '9840012345', '2020-04-03', 'no', 'Labour'], [hr], { owner: true }).status, 'changed');
});
