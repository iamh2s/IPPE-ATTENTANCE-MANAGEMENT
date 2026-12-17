// Every audit action the database writes has a plain label in the Audit log screen, and the CSV time reads in 12-hour text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if ((c.parentURL.includes('/js/audit.js') || c.parentURL.includes('/js/backup.js')) && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = async () => []; export const state = { profiles: [] }; export const label = (x) => String(x);'), shortCircuit: true };
      return next(s, c);
    }`),
);

test('AL-01 every *_change action written in schema.sql has a label in js/audit.js', async () => {
  const { ACTIONS } = await import('../js/audit.js');
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  const written = [...new Set([...schema.matchAll(/'([a-z_]+_change)'/g)].map((m) => m[1]))];
  // the check constraint's list, which also holds the actions that do not end in _change (export_all, leave_adjust, policy_edit)
  const list = /check \(action in \(([^)]*)\)\)/g;
  for (const m of schema.matchAll(list)) for (const a of m[1].matchAll(/'([a-z_]+)'/g)) if (!written.includes(a[1])) written.push(a[1]);
  assert.ok(written.length >= 8, 'found the actions');
  assert.deepEqual(written.filter((a) => !ACTIONS[a]), []);
  for (const a of written) assert.doesNotMatch(ACTIONS[a], /_/, `${a} reads as words`);
});

test('AL-02 the audit time in the CSV is the India date and a 12-hour time', async () => {
  const { auditTime } = await import('../js/audit.js');
  assert.equal(auditTime('2026-12-16T12:30:00+00:00'), '2026-12-16 6:00 PM');
});
