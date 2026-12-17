// Slice P (Thursday part): profiles.date_of_leaving, set by HR through upsert_employee (docs/orders/2026-12-17.md).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, rejectsWith, SKIP } from './harness.js';

const upsert = (w, who, p) => w.db.rpc(who, 'upsert_employee', { p });
const leaving = async (w, emp) => (await w.db.sql(`select date_of_leaving::text as d, active from public.profiles where id = $1`, [emp.id]))[0];

describe('date_of_leaving', { skip: SKIP }, () => {
  test('HR sets, changes and clears it; it is in the reply and audited old to new; it deactivates nobody', async (t) => {
    const w = await world(t);
    await upsert(w, w.hr, { id: w.e1.id, doj: '2024-08-01' });
    const r = await upsert(w, w.hr, { id: w.e1.id, date_of_leaving: '2026-12-31' });
    assert.equal(r.date_of_leaving, '2026-12-31');
    assert.deepEqual(await leaving(w, w.e1), { d: '2026-12-31', active: true });
    await upsert(w, w.hr, { id: w.e1.id, date_of_leaving: ' 2024-08-01 ' }); // the day of joining itself is fine
    await upsert(w, w.hr, { id: w.e1.id, date_of_leaving: '' });
    assert.equal((await leaving(w, w.e1)).d, null);
    const audit = await w.db.auditFor(w.e1, 'profile_change');
    assert.deepEqual(audit.slice(-3).map((a) => [JSON.parse(a.old_value).date_of_leaving, JSON.parse(a.new_value).date_of_leaving]),
      [[null, '2026-12-31'], ['2026-12-31', '2024-08-01'], ['2024-08-01', null]]);
  });

  test('before the date of joining, or not YYYY-MM-DD, is invalid_input and changes nothing', async (t) => {
    const w = await world(t);
    await upsert(w, w.hr, { id: w.e1.id, doj: '2024-08-01', date_of_leaving: '2025-01-31' });
    for (const d of ['2024-07-31', 'today', 'infinity', '31/12/2026', '2026-02-30', '1949-12-31']) {
      await rejectsWith(upsert(w, w.hr, { id: w.e1.id, date_of_leaving: d }), 'invalid_input');
    }
    await rejectsWith(upsert(w, w.hr, { id: w.e1.id, doj: '2025-02-01' }), 'invalid_input'); // a later joining date cannot pass the leaving date
    assert.equal((await leaving(w, w.e1)).d, '2025-01-31');
  });

  test('only HR: a supervisor or employee calling upsert_employee is forbidden', async (t) => {
    const w = await world(t);
    for (const who of [w.sup, w.e1]) await rejectsWith(upsert(w, who, { id: w.e1.id, date_of_leaving: '2026-12-31' }), 'forbidden');
    assert.equal((await leaving(w, w.e1)).d, null);
  });
});
