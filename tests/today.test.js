// Slice E: the Today card's state rules (who has not checked in today). Pure: no DOM, no network.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { todayState, groupToday, labelOf, rosterOf, STATES, LABEL } from '../js/today-rules.js';

const WEEKDAY = false;
const SUNDAY = true;
const open = { check_in: '2026-12-16T03:45:00Z', check_out: null, lunch_start: null, lunch_end: null, auto_out: false };
const lunching = { ...open, lunch_start: '2026-12-16T07:00:00Z', lunch_end: null };
const back = { ...open, lunch_start: '2026-12-16T07:00:00Z', lunch_end: '2026-12-16T08:00:00Z' };
const done = { ...back, check_out: '2026-12-16T12:30:00Z' };
const autoOut = { ...done, auto_out: true };

describe('no check-in row', () => {
  test('no check-in and no mark on a working day: Not checked in', () => {
    assert.equal(todayState({ mark: undefined, check: undefined, sunday: WEEKDAY }), 'notIn');
  });

  test('no check-in and no mark on a Sunday: Holiday', () => {
    assert.equal(todayState({ mark: undefined, check: undefined, sunday: SUNDAY }), 'holiday');
  });

  test('CL, SL, HL, LOP and CO with no check-in are On leave', () => {
    for (const code of ['CL', 'SL', 'HL', 'LOP', 'CO']) assert.equal(todayState({ mark: code, check: undefined, sunday: WEEKDAY }), 'leave', code);
  });

  test('OD is On duty and WFH is WFH', () => {
    assert.equal(todayState({ mark: 'OD', check: undefined, sunday: WEEKDAY }), 'duty');
    assert.equal(todayState({ mark: 'WFH', check: undefined, sunday: WEEKDAY }), 'wfh');
  });

  test('HOL is Holiday and P stays Marked present', () => {
    assert.equal(todayState({ mark: 'HOL', check: undefined, sunday: WEEKDAY }), 'holiday');
    assert.equal(todayState({ mark: 'P', check: undefined, sunday: WEEKDAY }), 'present');
  });

  test('A is Marked absent', () => {
    assert.equal(todayState({ mark: 'A', check: undefined, sunday: WEEKDAY }), 'absent');
  });

  test('PERM with no check-in is Permission (part day)', () => {
    assert.equal(todayState({ mark: 'PERM', check: undefined, sunday: WEEKDAY }), 'permission');
    assert.equal(labelOf('permission'), 'Permission (part day)');
  });

  test('a code not in the list gets its own state, labelled with the code', () => {
    assert.equal(todayState({ mark: 'XYZ', check: undefined, sunday: WEEKDAY }), 'mark:XYZ');
    assert.equal(labelOf('mark:XYZ'), 'Marked: XYZ');
  });

  test('a mark on a Sunday keeps the mark, not Holiday', () => {
    assert.equal(todayState({ mark: 'CL', check: undefined, sunday: SUNDAY }), 'leave');
  });
});

describe('a check-in row', () => {
  test('in the office, no lunch yet: In', () => {
    assert.equal(todayState({ check: open, sunday: WEEKDAY }), 'in');
  });

  test('lunch started and not ended: On lunch', () => {
    assert.equal(todayState({ check: lunching, sunday: WEEKDAY }), 'lunch');
  });

  test('back from lunch, not checked out: In', () => {
    assert.equal(todayState({ check: back, sunday: WEEKDAY }), 'in');
  });

  test('checked out: Out', () => {
    assert.equal(todayState({ check: done, sunday: WEEKDAY }), 'out');
  });

  test('checked out by the zone check (auto_out true): Auto-out (left the zone)', () => {
    assert.equal(todayState({ check: autoOut, sunday: WEEKDAY }), 'auto');
    assert.equal(labelOf('auto'), 'Auto-out (left the zone)');
  });

  test('auto_out wins even on a day with a mark', () => {
    assert.equal(todayState({ mark: 'WFH', check: autoOut, sunday: WEEKDAY }), 'auto');
  });

  test('a Sunday with a check-in is In, not Holiday', () => {
    assert.equal(todayState({ check: open, sunday: SUNDAY }), 'in');
  });

  test('a person with both a mark and a check-in is counted by the check-in', () => {
    assert.equal(todayState({ mark: 'CL', check: open, sunday: WEEKDAY }), 'in');
    assert.equal(todayState({ mark: 'WFH', check: done, sunday: WEEKDAY }), 'out');
  });
});

describe('groupToday', () => {
  const people = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const marks = new Map([['b', 'CL'], ['c', 'WFH'], ['d', 'CL']]);
  const checks = new Map([['c', open], ['d', done]]);
  const g = groupToday(people, marks, checks, WEEKDAY);

  test('every person lands in exactly one state', () => {
    const all = Object.values(g).flat().map((p) => p.id).sort();
    assert.deepEqual(all, ['a', 'b', 'c', 'd']);
  });

  test('the groups hold the right people, and only non-empty groups appear', () => {
    assert.deepEqual(g.notIn.map((p) => p.id), ['a']);
    assert.deepEqual(g.leave.map((p) => p.id), ['b']);
    assert.deepEqual(g.in.map((p) => p.id), ['c']);
    assert.deepEqual(g.out.map((p) => p.id), ['d']);
    assert.deepEqual(Object.keys(g), ['in', 'out', 'leave', 'notIn']);
  });

  test('unknown codes sit after the known states and before Not checked in', () => {
    const h = groupToday([{ id: 'a' }, { id: 'b' }, { id: 'c' }], new Map([['b', 'XYZ'], ['c', 'QQ']]), new Map(), WEEKDAY);
    assert.deepEqual(Object.keys(h), ['mark:QQ', 'mark:XYZ', 'notIn']);
  });

  test('every state has a label', () => {
    for (const s of STATES) assert.ok(labelOf(s), s);
    assert.deepEqual(Object.keys(LABEL).sort(), [...STATES].sort());
  });
});

describe('rosterOf (shared by the dashboard and the Today card)', () => {
  const profiles = [
    { id: 'h', active: true, supervisor_id: null },
    { id: 's', active: true, supervisor_id: 'h' },
    { id: 'e1', active: true, supervisor_id: 's' },
    { id: 'e2', active: false, supervisor_id: 's' },
    { id: 'e3', active: true, supervisor_id: 'h' },
  ];
  const ids = (me) => rosterOf({ me, profiles }).map((p) => p.id);

  test('HR: every active person; supervisor: their active team without themselves; employee: only themselves', () => {
    assert.deepEqual(ids({ id: 'h', role: 'hr' }), ['h', 's', 'e1', 'e3']);
    assert.deepEqual(ids({ id: 's', role: 'supervisor' }), ['e1']);
    assert.deepEqual(ids({ id: 'e3', role: 'employee' }), ['e3']);
  });
});
