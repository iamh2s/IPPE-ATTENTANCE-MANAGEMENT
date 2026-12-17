// Responsive and touch rules of css/style.css that a review found broken once: kept as plain checks on the file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('CS-01 no text is set under 12 px (.75rem) in the stylesheet, and no inline font size in the scripts', () => {
  const small = [...css.matchAll(/font-size:\s*([0-9.]+)(rem|em|px)/g)].filter(([, n, u]) => (u === 'px' ? Number(n) : Number(n) * 16) < 12).map((m) => m[0]);
  assert.deepEqual(small, []);
  for (const f of ['late.js', 'payroll.js', 'today.js']) {
    const src = readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8');
    for (const [, n] of src.matchAll(/'font-size':\s*(\d+)/g)) assert.ok(Number(n) >= 12, `${f} font-size ${n}`);
  }
});

test('CS-02 the Today card summary toggles are at least 44 px tall', () => {
  const rule = css.match(/\.today-group summary\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(rule, /min-height:\s*44px/);
});

test('CS-03 every checkbox sits in a .check label whose tap area is at least 44 px', () => {
  assert.match(css.match(/\n\.check\s*\{[^}]*\}/)?.[0] ?? '', /min-height:\s*44px/);
  const boxes = [...html.matchAll(/<label[^>]*>\s*<input[^>]*type="checkbox"/g)].map((m) => m[0]);
  assert.ok(boxes.length >= 4);
  for (const b of boxes) assert.match(b, /class="check"/, b);
});
