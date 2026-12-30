// Live Supabase loads pg-safeupdate for PostgREST sessions: a DELETE or UPDATE with no WHERE fails ("DELETE requires a
// WHERE clause"), inside a function or a CTE too, for the RPC and everything it calls (helpers, triggers). PGlite can't
// load it, so this reads schema.sql: every DELETE and UPDATE in it needs a WHERE at its own level, except in the
// functions below, which only pg_cron or the SQL Editor run (those sessions don't load safeupdate).
// Found live on 30 Dec: mail_take's `with gone as (delete from private.mail_outbox returning *)` got HTTP 400 every minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SCHEMA_FILE } from './harness.js';

const NOT_API = new Set([
  'private.night_close',   // pg_cron only
  'private.set_mail_url',  // the owner, in the SQL Editor
]);

// The SQL with comments and string contents blanked (same length, same lines), so keywords there don't count.
export function code(sql) {
  let out = '';
  for (let i = 0; i < sql.length;) {
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i);
      const j = end < 0 ? sql.length : end;
      out += ' '.repeat(j - i); i = j;
    } else if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
      out += "'" + sql.slice(i + 1, j).replace(/[^\n]/g, ' ') + "'"; i = j + 1;
    } else { out += sql[i]; i++; }
  }
  return out;
}

// Each DELETE and UPDATE (not ON CONFLICT ... DO UPDATE, not FOR UPDATE) that has no WHERE at its own level: the text up
// to its ';' or the ')' that closes it (a CTE), skipping what is inside its own parentheses (subqueries).
export function unguarded(sql) {
  const c = code(sql).toLowerCase();
  const fns = [...c.matchAll(/create\s+or\s+replace\s+function\s+([\w.]+)\s*\(|^do\b/gm)].map((m) => ({ at: m.index, name: m[1] ?? 'do block' }));
  const found = [];
  for (const m of c.matchAll(/(?<!\bdo\s+)\b(delete\s+from|update\s+(?:only\s+)?[a-z_][\w.]*(?:\s+(?:as\s+)?(?!set\b)[a-z_]\w*)?\s+set)\b/g)) {
    let depth = 0, top = '', i = m.index;
    for (; i < c.length; i++) {
      const ch = c[i];
      if (ch === '(') depth++;
      else if (ch === ')') { if (depth === 0) break; depth--; }
      else if (ch === ';' && depth === 0) break;
      else if (depth === 0) top += ch;
    }
    if (/\bwhere\b/.test(top)) continue;
    const fn = fns.filter((f) => f.at < m.index).pop();
    found.push({ fn: fn?.name ?? 'top level', line: sql.slice(0, m.index).split('\n').length, stmt: top.replace(/\s+/g, ' ').trim().slice(0, 80) });
  }
  return found;
}

test('the checker finds a DELETE or UPDATE with no WHERE, in a CTE too, and ignores ON CONFLICT, FOR UPDATE, strings and comments', () => {
  const f = (s) => unguarded(`create or replace function public.f() returns void language plpgsql as $$ begin ${s} end $$;`).length;
  assert.equal(f('with gone as (delete from private.mail_outbox returning *) select 1 from gone g where g.id > 0;'), 1, 'the live bug');
  assert.equal(f('with gone as (delete from private.mail_outbox where true returning *) select 1;'), 0);
  assert.equal(f('delete from t;'), 1);
  assert.equal(f('update public.t set a = (select b from u where u.id = 1);'), 1, 'a WHERE in a subquery is not the statement\'s');
  assert.equal(f('update public.t x set a = 1 where x.id = 2;'), 0);
  assert.equal(f('insert into t (id) values (1) on conflict (id) do update set a = 2;'), 0);
  assert.equal(f('select * into r from t where id = 1 for update;'), 0);
  assert.equal(f("raise exception 'delete from t'; -- update t set a = 1"), 0);
});

test('pg-safeupdate: every DELETE and UPDATE an RPC can reach has a WHERE (live PostgREST sessions refuse one without)', () => {
  const found = unguarded(readFileSync(SCHEMA_FILE, 'utf8'));
  const bad = found.filter((x) => !NOT_API.has(x.fn));
  assert.deepEqual(bad, [], `no WHERE: ${JSON.stringify(bad, null, 1)}`);
});
