// Slice P: the leave balance card and HR's adjust form, pure rules (js/balance-rules.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balanceLines, adjustProblem, adjustText, ADJUST_CODES, JOINER_MONTH } from '../js/balance-rules.js';

const B = (o = {}) => ({
  employee_id: 'u', year: 2026,
  cl: { allowance: 12, adjusted: 1, used: 2.5, balance: 10.5 }, sl: { allowance: 9, adjusted: 0, used: 1, balance: 8 },
  el: { eligible: true, unlocks_on: '2026-12-11', allowance: 15, adjusted: 0, used: 1, balance: 14 },
  co: { earned: 2, used: 1, balance: 1 }, adjustments: [], ...o,
});
const line = (lines, k) => lines.find((l) => l.key === k);

test('BL-01 CL, SL, EL and comp-off each say used and left', () => {
  const l = balanceLines(B(), '2026-12-17');
  assert.deepEqual(l.map((x) => x.key), ['CL', 'SL', 'EL', 'CO']);
  assert.equal(line(l, 'CL').text, '2.5 used, 10.5 left');
  assert.equal(line(l, 'SL').text, '1 used, 8 left');
  assert.equal(line(l, 'EL').text, '1 used, 14 left');
  assert.equal(line(l, 'CO').text, '1 used, 1 left');
  assert.match(line(l, 'CL').label, /Casual leave/);
});

test('BL-02 EL before the unlock day says when it unlocks; a person who gets no EL (labour) has no EL line', () => {
  const locked = balanceLines(B({ el: { eligible: true, unlocks_on: '2027-03-05', allowance: 0, adjusted: 0, used: 0, balance: 0 } }), '2026-12-17');
  assert.equal(line(locked, 'EL').text, '15 days, unlocks on 05 Mar 2027');
  assert.equal(line(locked, 'EL').locked, true);
  const labour = balanceLines(B({ el: { eligible: false, unlocks_on: null, allowance: 0, adjusted: 0, used: 0, balance: 0 } }), '2026-12-17');
  assert.equal(line(labour, 'EL'), undefined);
  const noDoj = balanceLines(B({ el: { eligible: true, unlocks_on: null, allowance: 15, adjusted: 0, used: 0, balance: 15 } }), '2026-12-17');
  assert.equal(line(noDoj, 'EL').text, '0 used, 15 left');
});

test('BL-03 a balance below zero (HR marked more than was left) is marked over, in words', () => {
  const l = balanceLines(B({ cl: { allowance: 12, adjusted: 0, used: 13, balance: -1 } }), '2026-12-17');
  assert.equal(line(l, 'CL').over, true);
  assert.equal(line(l, 'CL').text, '13 used, over by 1');
  assert.equal(line(balanceLines(B(), '2026-12-17'), 'CL').over, false);
});

test('BL-04 HR adjustment: a person, CL SL EL or CO, a non-zero step of 0.5 up to 31 either way, a plain reason', () => {
  const ok = { person: 'u', code: 'CL', days: 1, reason: 'Joining month' };
  assert.equal(adjustProblem(ok), '');
  assert.deepEqual(ADJUST_CODES, ['CL', 'SL', 'EL', 'CO']);
  assert.equal(adjustProblem({ ...ok, days: -0.5 }), '');
  assert.equal(adjustProblem({ ...ok, days: 31 }), '');
  for (const days of [0, 0.25, 0.75, 31.5, -32, NaN]) assert.match(adjustProblem({ ...ok, days }), /0\.5/, String(days));
  assert.match(adjustProblem({ ...ok, person: '' }), /person/i);
  assert.match(adjustProblem({ ...ok, code: 'HL' }), /type/i);
  assert.match(adjustProblem({ ...ok, reason: ' ' }), /reason/i);
  assert.match(adjustProblem({ ...ok, reason: 'a\u200Bb' }), /plain text/);
});

test('BL-05 the joining-month quick fill and the list wording', () => {
  assert.deepEqual(JOINER_MONTH, [{ code: 'CL', days: 1 }, { code: 'SL', days: 1 }]);
  assert.equal(adjustText({ code: 'CL', days: 1, reason: 'Joining month', created_by_name: 'Hana HR' }), 'CL +1: Joining month (Hana HR)');
  assert.equal(adjustText({ code: 'SL', days: -0.5, reason: 'Wrong entry', created_by_name: 'Hana HR' }), 'SL -0.5: Wrong entry (Hana HR)');
});

test('BL-06 an employee asking for more than is left, or for EL before it unlocks, is stopped with the numbers (the server refuses too)', async () => {
  const { leaveBalanceProblem } = await import('../js/balance-rules.js');
  const b = B();
  assert.equal(leaveBalanceProblem({ code: 'CL', days: 10.5, from: '2026-12-18', bal: b }), '');
  assert.match(leaveBalanceProblem({ code: 'CL', days: 11, from: '2026-12-18', bal: b }), /10\.5 casual leave left.*asks for 11/i);
  assert.match(leaveBalanceProblem({ code: 'HL', days: 0.5, from: '2026-12-18', bal: B({ cl: { ...b.cl, balance: 0 } }) }), /casual leave/i); // half-day uses CL
  assert.match(leaveBalanceProblem({ code: 'SL', days: 9, from: '2026-12-18', bal: b }), /8 sick leave left/i);
  assert.equal(leaveBalanceProblem({ code: 'LOP', days: 40, from: '2026-12-18', bal: b }), ''); // LOP never runs out
  assert.equal(leaveBalanceProblem({ code: 'CL', days: 99, from: '2026-12-18', bal: null }), ''); // balance not read: the server decides
  const locked = B({ el: { eligible: true, unlocks_on: '2027-03-05', allowance: 0, adjusted: 0, used: 0, balance: 0 } });
  assert.match(leaveBalanceProblem({ code: 'EL', days: 1, from: '2027-03-04', bal: locked }), /starts on 04 Mar 2027|starts on 05 Mar 2027/);
  assert.equal(leaveBalanceProblem({ code: 'EL', days: 1, from: '2027-03-05', bal: B({ el: { ...locked.el, allowance: 15, balance: 15 } }) }), '');
});

test('BL-07 HR approving leave beyond the balance is warned first, with the numbers; within the balance, LOP and CO there is no warning', async () => {
  const { approveBeyondText } = await import('../js/balance-rules.js');
  const b = B();
  assert.equal(approveBeyondText({ code: 'CL', days: 10.5, full_name: 'Eve One' }, b), '');
  assert.match(approveBeyondText({ code: 'CL', days: 12, full_name: 'Eve One' }, b), /Eve One has 10\.5 casual leave left.*asks for 12.*Approve anyway\?/);
  assert.match(approveBeyondText({ code: 'HL', days: 0.5, full_name: 'Eve One' }, B({ cl: { ...b.cl, balance: 0 } })), /casual leave/);
  assert.equal(approveBeyondText({ code: 'LOP', days: 40, full_name: 'Eve One' }, b), '');
  assert.equal(approveBeyondText({ code: 'CL', days: 40, full_name: 'Eve One' }, null), '');
});

test('BL-08 the history header gives each balance as allowed, used and left; EL shows its unlock day when locked', async () => {
  const { balanceDetail } = await import('../js/balance-rules.js');
  const d = balanceDetail(B({ el: { eligible: true, unlocks_on: '2099-01-01', allowance: 0, adjusted: 0, used: 0, balance: 0 } }), '2026-12-17');
  assert.deepEqual(d.map((x) => x.key), ['CL', 'SL', 'EL', 'CO']);
  assert.equal(line(d, 'CL').text, 'allowed 13, used 2.5, left 10.5');
  assert.equal(line(d, 'SL').text, 'allowed 9, used 1, left 8');
  assert.equal(line(d, 'EL').text, '15 days, unlocks on 01 Jan 2099');
  assert.equal(line(d, 'CO').text, 'earned 2, used 1, left 1');
  assert.equal(line(balanceDetail(B({ el: { eligible: false } }), '2026-12-17'), 'EL'), undefined);
});
