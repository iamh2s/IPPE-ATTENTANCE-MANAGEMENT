// The Policies page: what HR may save. Plain text only; line breaks are \n. The server checks the same.
import { HIDDEN } from './corrections.js';

export const POLICY_MAX = 20000;
export const POLICY_TITLES = { leave: 'Leave policy', privacy: 'Privacy policy' };

export const normalizePolicy = (t) => t.replace(/\r\n?/g, '\n');

export function policyProblem(body) {
  if (body.length > POLICY_MAX) return 'The policy can be at most 20,000 characters.';
  if (/\t/.test(body)) return 'Remove the tab characters: use spaces.';
  if (HIDDEN.test(body.replace(/\n/g, ''))) return 'Use plain text: no hidden or control characters.';
  return '';
}
