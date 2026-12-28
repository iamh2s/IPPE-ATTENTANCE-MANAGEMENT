// The phone bottom bar (js/nav.js): only as many items as fit, readable; the rest are under "More", in order, with focus and the active state kept.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { barCount, layoutNav, ITEM_MIN } from '../js/nav.js';

const MENU = ['dashboard', 'my', 'mark', 'reports', 'payroll', 'late', 'history', 'holidays', 'policies'];
const GENERAL = ['people', 'departments', 'codes', 'workhours', 'requests', 'balances', 'zones', 'audit'];

class Li {
  constructor(id) { this.id = id; this.hidden = false; this.current = false; this.link = { focus: () => { document.activeElement = this.link; } }; }
  querySelector() { return this.current ? {} : null; }
}
class List {
  constructor(items) { this.children = items; items.forEach((li) => (li.parent = this)); }
  take(nodes) { // a node leaves its old parent and loses focus, as in a browser
    for (const n of nodes) {
      n.parent.children = n.parent.children.filter((c) => c !== n);
      n.parent = this;
      if (document.activeElement === n.link) document.activeElement = null;
    }
  }
  append(...n) { this.take(n); this.children.push(...n); }
  prepend(...n) { this.take(n); this.children.unshift(...n); }
  querySelector() { return this.children.find((c) => c.current) ? {} : null; }
}
let menuList, sheetList, items, sheet, more;
const ids = (list) => list.children.filter((li) => !li.hidden).map((li) => li.id);
const lay = (n) => layoutNav({ menuList, sheetList, sheet, more }, n, items);
const allow = (list) => { for (const li of items.concat(sheetList.children)) li.hidden = !list.includes(li.id); };

beforeEach(() => {
  globalThis.document = { activeElement: null };
  items = MENU.map((id) => new Li(id));
  menuList = new List([...items]);
  sheetList = new List(GENERAL.map((id) => new Li(id)));
  sheet = { hidden: false };
  more = { hidden: false, attrs: {}, toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; } };
});

test('NB-01 every item in the bar gets at least 64 px at 320 to 1023 px, and never fewer than 3 items', () => {
  const room = (vw) => Math.min(544, vw - 24) - 16 - 56; // the bar's width, less its padding and the More button
  for (let vw = 320; vw < 1024; vw++) {
    const n = barCount(vw);
    assert.ok(n >= 3 && n <= 9, `${vw}: ${n}`);
    assert.ok(room(vw) / n >= ITEM_MIN, `${vw}: ${n} items get ${room(vw) / n} px`);
    assert.ok(n === 9 || room(vw) / (n + 1) < ITEM_MIN, `${vw}: one more would not fit`);
  }
  assert.deepEqual([320, 360, 375, 414, 480, 600, 1000].map(barCount), [3, 4, 4, 4, 6, 7, 7]);
  assert.equal(barCount(200), 3, 'a tiny window still keeps three');
});

test('NB-02 HR at 375 px: the first 4 stay in the bar; the other 5 lead the More sheet, ahead of General, in order', () => {
  lay(barCount(375));
  assert.deepEqual(ids(menuList), MENU.slice(0, 4));
  assert.deepEqual(ids(sheetList), [...MENU.slice(4), ...GENERAL]);
  assert.equal(more.hidden, false);
  assert.equal(sheet.hidden, false);
});

test('NB-03 keyboard order is the bar, then the sheet; widening and narrowing again always gives the same layout', () => {
  lay(4);
  lay(Infinity);
  assert.deepEqual(ids(menuList), MENU, 'sidebar: every item back in the menu, in order');
  assert.deepEqual(ids(sheetList), GENERAL);
  lay(3);
  lay(7);
  lay(4);
  assert.deepEqual(ids(menuList).concat(ids(sheetList)), [...MENU, ...GENERAL], 'one reading order, whatever the width before');
});

test('NB-04 someone who can open 4 sections at 320 px: 3 in the bar, the 4th under More; with 3 or fewer and no General there is no More', () => {
  allow(['dashboard', 'my', 'mark', 'reports']);
  sheetList.children.forEach((li) => (li.hidden = true));
  lay(3);
  assert.deepEqual(ids(menuList), ['dashboard', 'my', 'mark']);
  assert.deepEqual(ids(sheetList), ['reports']);
  assert.equal(more.hidden, false);
  allow(['dashboard', 'my', 'mark']);
  sheetList.children.forEach((li) => (li.hidden = true));
  lay(3);
  assert.equal(more.hidden, true, 'nothing to put behind it');
  assert.equal(sheet.hidden, true);
  assert.deepEqual(ids(menuList), ['dashboard', 'my', 'mark']);
});

test('NB-05 sections a person may not open are never counted or moved: they stay hidden in the menu', () => {
  allow(['dashboard', 'my', 'payroll', 'late', 'history']); // 5 live, 4 hidden between and after
  sheetList.children.forEach((li) => (li.hidden = true));
  lay(4);
  assert.deepEqual(ids(menuList), ['dashboard', 'my', 'payroll', 'late']);
  assert.deepEqual(ids(sheetList), ['history']);
  assert.ok(sheetList.children.filter((li) => MENU.includes(li.id)).every((li) => !li.hidden), 'only live items were moved');
});

test('NB-06 an item that moves keeps its focus, and one that does not move is left alone', () => {
  const history = items.find((li) => li.id === 'history');
  history.link.focus();
  lay(4); // history moves into the sheet
  assert.equal(document.activeElement, history.link);
  const dash = items[0];
  dash.link.focus();
  lay(4);
  assert.equal(document.activeElement, dash.link);
  document.activeElement = 'somewhere else';
  lay(7);
  assert.equal(document.activeElement, 'somewhere else', 'focus outside the bar is not taken');
});

test('NB-07 More shows the active state when the current page is behind it (spilled or General), and not when the bar holds it', () => {
  items[0].current = true; // Dashboard
  lay(4);
  assert.equal('data-active' in more.attrs, false);
  items[0].current = false;
  items.find((li) => li.id === 'history').current = true;
  lay(4);
  assert.equal('data-active' in more.attrs, true, 'a spilled item');
  lay(Infinity);
  assert.equal('data-active' in more.attrs, false, 'on a wide screen history is in the menu again');
  items.find((li) => li.id === 'history').current = false;
  sheetList.children.find((li) => li.id === 'zones').current = true;
  lay(4);
  assert.equal('data-active' in more.attrs, true, 'a General item');
});

test('NB-08 the shell fits the bar on sign-in and on every route change; the CSS marks More when active and lets a long sheet scroll', () => {
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.match(app, /import \* as bar from '\.\/nav\.js';/);
  assert.match(app.slice(app.indexOf('function start()')), /bar\.fit\(\)[\s\S]*function route\(/, 'start fits the bar after it hides the sections');
  assert.match(app.slice(app.indexOf('async function route(')), /bar\.fit\(\)/, 'route fits it after it sets aria-current');
  const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.more\[data-active\]\s*\{/);
  assert.match(css, /#nav-general\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(css, /#nav-general\s*\{[^}]*max-height:\s*none/, 'the sidebar does not scroll its own list');
});
