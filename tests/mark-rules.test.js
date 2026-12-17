// Which status codes the Mark screen offers (owner, 18:10: a supervisor marks only P, A and OD; HR may use any active code).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markableCodes, SUPERVISOR_CODES } from '../js/mark-rules.js';

const codes = ['P', 'A', 'WFH', 'OD', 'PERM', 'HL', 'CL', 'SL', 'EL', 'LOP', 'CO', 'HOL'].map((code) => ({ code, label: code, active: true }));

test('MR-01 a supervisor is offered only P, A and OD, in the order of the code list', () => {
  assert.deepEqual(SUPERVISOR_CODES, ['P', 'A', 'OD']);
  assert.deepEqual(markableCodes(codes, { hr: false }).map((c) => c.code), ['P', 'A', 'OD']);
});

test('MR-02 HR is offered every active code; WFH only for a person who may work from home', () => {
  assert.equal(markableCodes(codes, { hr: true, wfhEligible: true }).length, 12);
  assert.equal(markableCodes(codes, { hr: true, wfhEligible: false }).some((c) => c.code === 'WFH'), false);
});

test('MR-03 inactive codes are never offered, to anyone', () => {
  const off = codes.map((c) => (c.code === 'OD' || c.code === 'CL' ? { ...c, active: false } : c));
  assert.deepEqual(markableCodes(off, { hr: false }).map((c) => c.code), ['P', 'A']);
  assert.equal(markableCodes(off, { hr: true, wfhEligible: true }).some((c) => c.code === 'CL'), false);
});

test('MR-04 a supervisor is never offered WFH, even for a person who may work from home', () => {
  assert.equal(markableCodes(codes, { hr: false, wfhEligible: true }).some((c) => c.code === 'WFH'), false);
});
