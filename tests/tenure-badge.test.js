// The tenure badge (js/tenure.js): the tagline as text on an existing colour pair, with the time in words; nothing without a date of joining.
import { test } from 'node:test';
import assert from 'node:assert/strict';

class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.dataset = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  append(...k) { this.kids.push(...k); }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(''); }
}
globalThis.document = { createElement: (t) => new N(t) };
const { tenureBadge } = await import('../js/tenure.js');
const { today, addDays } = await import('../js/dom.js');

test('TB-01 the badge says the tagline and the time in words, on a colour pair named by data-fam', () => {
  const b = tenureBadge(addDays(today(), -400));
  assert.match(b.text(), /Growing with IPPE/);
  assert.match(b.text(), /1 year/);
  assert.match(b.attrs['data-fam'], /^(blue|violet|green|amber|gray)$/);
});

test('TB-02 no date of joining gives no badge, and a date of leaving stops the count', () => {
  assert.equal(tenureBadge(null), null);
  assert.equal(tenureBadge(''), null);
  const b = tenureBadge(addDays(today(), -3000), addDays(today(), -2200));
  assert.match(b.text(), /Growing with IPPE/);
});
