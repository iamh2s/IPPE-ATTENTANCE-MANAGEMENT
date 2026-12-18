// Departments (update #2): the pure rules, the screen's place in the page, and the owner/Admin wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { departmentProblem, pickerItems, filterNames, canonical } from '../js/departments-rules.js';

const LIST = [{ id: 1, name: 'Logistics', active: true }, { id: 2, name: 'IT', active: true }, { id: 3, name: 'Old', active: false }];
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('DP-01 a department name: plain text, not blank, within 100, no formula start, no duplicate in any case', () => {
  assert.equal(departmentProblem('Stores', LIST), '');
  assert.match(departmentProblem('  ', LIST), /Type the department name/);
  assert.match(departmentProblem('x'.repeat(101), LIST), /100 characters/);
  assert.match(departmentProblem('=SUM(A1)', LIST), /cannot start with/);
  assert.match(departmentProblem('Bad\u200Bname', LIST), /plain text/);
  assert.match(departmentProblem('it', LIST), /already on the list/);
  assert.equal(departmentProblem('it', LIST, 2), '', 'renaming a department to its own name in another case is fine');
});

test('DP-02 the picker offers active departments, A to Z, and a person\'s own switched-off one marked (off)', () => {
  assert.deepEqual(pickerItems(LIST), [['', 'None'], ['IT', 'IT'], ['Logistics', 'Logistics']]);
  assert.deepEqual(pickerItems(LIST, 'Old'), [['', 'None'], ['IT', 'IT'], ['Logistics', 'Logistics'], ['Old', 'Old (off)']]);
});

test('DP-03 filters list every department; before the list is read they fall back to the names people have', () => {
  assert.deepEqual(filterNames(LIST, []), ['IT', 'Logistics', 'Old']);
  assert.deepEqual(filterNames(null, [{ department: 'Stores' }, { department: 'Stores' }, { department: null }]), ['Stores']);
});

test('DP-04 a typed department is matched in any case to the list\'s spelling; off or unknown is null unless it is the person\'s current one', () => {
  assert.equal(canonical(LIST, 'logistics'), 'Logistics');
  assert.equal(canonical(LIST, 'Stores'), null);
  assert.equal(canonical(LIST, 'Old'), null);
  assert.equal(canonical(LIST, 'old', 'Old'), 'Old');
});

test('DP-05 the Departments screen is in the menu and the page, for HR only; people pick from a list', () => {
  const html = read('index.html');
  assert.match(html, /id="nav-departments" href="#departments"/);
  for (const id of ['sec-departments', 'dep-form', 'dep-name', 'dep-table']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /<select id="ppl-dept">/);
  assert.match(read('js/app.js'), /departments: \{ title: 'Departments', roles: \['hr'\]/);
});

test('DP-06 Staff is shown as Admin everywhere a label is built, and the stored value stays staff', () => {
  for (const f of ['js/people.js', 'js/history.js', 'js/import.js', 'js/import-rules.js']) assert.doesNotMatch(read(f), /'Staff'/, f);
  assert.match(read('index.html'), /<option value="staff">Admin<\/option>/);
  assert.doesNotMatch(read('index.html'), /<option value="staff">Staff<\/option>/);
});

test('DP-07 the owner badge and the owner-only controls are in People; the role chip says Owner', () => {
  const p = read('js/people.js');
  assert.match(p, /set_owner/);
  assert.match(p, /'Only an owner can change this person\.'/);
  assert.match(read('js/app.js'), /me\.is_owner \? 'Owner'/);
});
