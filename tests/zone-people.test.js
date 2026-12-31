// Spec R1: who a zone is for (js/zone-people.js). Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eligible, matches, whoText } from '../js/zone-people.js';

const P = (id, name, o = {}) => ({ id, full_name: name, emp_code: id.toUpperCase(), department: 'Ops', role: 'employee', supervisor_id: null, active: true, ...o });
const PEOPLE = [
  P('h1', 'Hana HR', { role: 'hr' }), P('s1', 'Sam Sup', { role: 'supervisor' }), P('s2', 'Sia Sup', { role: 'supervisor' }),
  P('e1', 'Eve One', { supervisor_id: 's1', department: 'Site' }), P('e2', 'Raj Two', { supervisor_id: 's1' }), P('e3', 'Zed Three', { supervisor_id: 's2' }),
  P('e4', 'Old Hand', { supervisor_id: 's1', active: false }),
];

test('ZP-01 an HR zone can be for any active person: employees, supervisors and HR; never a deactivated one', () => {
  assert.deepEqual(eligible(PEOPLE, { kind: 'hr' }).map((p) => p.id), ['e1', 'h1', 'e2', 's1', 's2', 'e3'], 'by name');
});

test('ZP-02 a supervisor\'s zone can be for chosen people from that supervisor\'s team only: not other teams, not the supervisor, not a deactivated person', () => {
  assert.deepEqual(eligible(PEOPLE, { kind: 'team', owner: 's1' }).map((p) => p.id), ['e1', 'e2']);
  assert.deepEqual(eligible(PEOPLE, { kind: 'team', owner: 's2' }).map((p) => p.id), ['e3']);
  assert.deepEqual(eligible(PEOPLE, { kind: 'team', owner: 'nobody' }), []);
  assert.deepEqual(eligible(undefined, { kind: 'hr' }), []);
});

test('ZP-03 the search matches name, code and department, any case, ignoring spaces around it; empty matches all', () => {
  const e1 = PEOPLE[3];
  for (const q of ['eve', 'EVE ONE', ' E1 ', 'e1', 'site', 'SIT']) assert.equal(matches(e1, q), true, q);
  for (const q of ['raj', 'xyz', 'ops']) assert.equal(matches(e1, q), false, q);
  assert.equal(matches(e1, ''), true);
  assert.equal(matches(P('x', 'No Dept', { department: null, emp_code: null }), 'no'), true, 'missing code and department do not break it');
});

test('ZP-04 the list says Everyone, Whole team, or the people: "3 people: A, B, C", more than three end with "…"', () => {
  const byId = new Map(PEOPLE.map((p) => [p.id, p]));
  assert.equal(whoText({ scope: 'everyone' }, byId), 'Everyone');
  assert.equal(whoText({ scope: 'team' }, byId), 'Whole team');
  assert.equal(whoText({ scope: 'people', people: ['e1'] }, byId), '1 person: Eve One');
  assert.equal(whoText({ scope: 'people', people: ['e1', 'e2', 'h1'] }, byId), '3 people: Eve One, Raj Two, Hana HR');
  assert.equal(whoText({ scope: 'people', people: ['e1', 'e2', 'h1', 's1', 's2'] }, byId), '5 people: Eve One, Raj Two, Hana HR…');
  assert.equal(whoText({ scope: 'people', people: ['e1', 'gone'] }, byId), '2 people: Eve One, someone no longer listed');
  assert.equal(whoText({ scope: 'people' }, byId), 'Chosen people', 'a zone you may not edit carries no list');
  assert.equal(whoText({ scope: 'people', people: [] }, byId), 'Chosen people');
});
