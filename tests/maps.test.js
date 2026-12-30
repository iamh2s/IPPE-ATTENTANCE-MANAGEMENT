// Spec N, Google Maps links: the paste parser and URL builder (js/geo.js), the "View on Google Maps" link, the zone form and zone list, HR's History.
// Links only: no API key, no script, and a pasted link is never fetched or opened.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { parseMapsText, mapsUrl, accuracyText, MAX_PASTE } from '../js/geo.js';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (c.parentURL.includes('/js/zones.js') && s === './api.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const rpc = (...a) => globalThis.__zn.rpc(...a); export const state = globalThis.__zn.state;'), shortCircuit: true };
      return next(s, c);
    }`),
);

const ok = (text, lat, lng) => assert.deepEqual(parseMapsText(text), { lat, lng }, text);
const bad = (text, re = /right-click/i) => {
  const r = parseMapsText(text);
  assert.equal(r.lat, undefined, text);
  assert.match(r.problem, re, text);
};

// ---------- N1: every format ----------
test('MP-01 the numbers Google Maps copies on right-click, with a comma, a space, or both', () => {
  ok('12.97160, 77.59460', 12.9716, 77.5946);
  ok('  12.9716,77.5946  ', 12.9716, 77.5946);
  ok('12.9716 77.5946', 12.9716, 77.5946);
  ok('-33.8688, 151.2093', -33.8688, 151.2093);
  ok('13, 80', 13, 80);
});

test('MP-02 a full link: the place pin (!3d !4d) is read first, before the map centre', () => {
  ok('https://www.google.com/maps/place/Head+office/@12.9716,77.5946,17z/data=!3m1!4b1!4m6!3m5!1s0x3bae:0x1!8m2!3d12.9720!4d77.5950', 12.972, 77.595);
});

test('MP-03 q=, query= and ll= follow the pin; a comma may be %2C', () => {
  ok('https://www.google.com/maps?q=12.9716,77.5946', 12.9716, 77.5946);
  ok('https://www.google.com/maps/search/?api=1&query=12.9716%2C77.5946', 12.9716, 77.5946);
  ok('https://maps.google.com/?ll=12.9716,77.5946&z=15', 12.9716, 77.5946);
  ok('https://www.google.com/maps/@1.0,2.0,15z/data=!3m1!1e3?q=5.5,6.5', 5.5, 6.5); // q beats the centre
  ok('https://www.google.com/maps/place/X/@1.0,2.0,15z/data=!8m2!3d3.5!4d4.5?q=5.5,6.5', 3.5, 4.5); // the pin beats q
});

test('MP-04 the map centre (@lat,lng,) is the last resort', () => {
  ok('https://www.google.com/maps/@12.9716,77.5946,15z', 12.9716, 77.5946);
  ok('https://www.google.com/maps/@-12.9716,-77.5946,15z', -12.9716, -77.5946);
});

// ---------- N2: what is refused ----------
test('MP-05 short links and any other unreadable text fill in nothing, and the message says to right-click and copy the numbers', () => {
  bad('https://maps.app.goo.gl/AbC123xyz');
  bad('https://goo.gl/maps/AbC123');
  bad('http://MAPS.APP.GOO.GL/x');
  bad('Near the main gate');
  bad('');
  bad('   ');
  bad('12.9716');
  bad('12.9716, 77.5946, 5');
  bad('https://example.com/?q=12.9716,77.5946'); // not a Google Maps link
  bad('https://www.google.com/search?q=12.9716,77.5946'); // a Google page, but not Maps
  bad('javascript:alert(1)');
});

test('MP-06 numbers off the globe are refused with their own message, at the edges and beyond', () => {
  ok('90, 180', 90, 180);
  ok('-90, -180', -90, -180);
  for (const t of ['90.0001, 10', '-90.5, 10', '10, 180.0001', '10, -181', '100, 200', 'https://www.google.com/maps?q=91,10', 'https://www.google.com/maps/@12,200,15z', 'https://www.google.com/maps/place/x/data=!3d95!4d10']) bad(t, /latitude.*-90 to 90.*longitude.*-180 to 180/i);
});

test('MP-07 a pasted link is never fetched or opened', () => {
  const real = { fetch: globalThis.fetch, open: globalThis.open };
  let touched = 0;
  globalThis.fetch = () => { touched++; };
  globalThis.open = () => { touched++; };
  try {
    parseMapsText('https://maps.app.goo.gl/AbC123');
    parseMapsText('https://www.google.com/maps/@12.9716,77.5946,15z');
  } finally {
    globalThis.fetch = real.fetch;
    globalThis.open = real.open;
  }
  assert.equal(touched, 0);
});

// ---------- T-150: a long paste is answered at once ----------
const took = (text) => {
  const t0 = performance.now();
  const r = parseMapsText(text);
  return [performance.now() - t0, r];
};

test('MP-13 text over the cap is refused at once, whatever it holds, and the message still says what to do', () => {
  assert.ok(MAX_PASTE > 2000, 'above the longest Google Maps place link (about 2,000 characters)');
  for (const text of ['1' + ' '.repeat(30000) + 'x', '12.9716, 77.5946'.padEnd(MAX_PASTE + 1, ' '), 'https://www.google.com/maps/@12.9716,77.5946,15z/' + 'a'.repeat(MAX_PASTE)]) {
    const [ms, r] = took(text);
    assert.ok(ms < 100, `took ${ms} ms`);
    assert.equal(r.lat, undefined);
    assert.match(r.problem, /too long.*right-click/i);
  }
});

test('MP-14 under the cap, a run of spaces cannot make the numbers pattern slow (no backtracking)', () => {
  for (const text of ['1' + ' '.repeat(MAX_PASTE - 2) + 'x', ' '.repeat(MAX_PASTE), '1' + ' ,'.repeat(MAX_PASTE / 2 - 1), '1 ' + ' '.repeat(MAX_PASTE - 4) + '2x']) {
    const [ms, r] = took(text);
    assert.ok(ms < 100, `took ${ms} ms`);
    assert.equal(r.lat, undefined);
  }
});

test('MP-15 a real, long place link (over 2,000 characters) is still read, and the paste box allows the same length', () => {
  const link = 'https://www.google.com/maps/place/Head+office/@12.9716,77.5946,17z/data=' + '!3m1!4b1!4m6!3m5!1s0x3bae1670c9b44e6d:0xf8dfc3e8517e4fe0!8m2'.repeat(35) + '!3d12.9720!4d77.5950';
  assert.ok(link.length > 2000 && link.length <= MAX_PASTE, String(link.length));
  ok(link, 12.972, 77.595);
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, new RegExp(`<input id="zone-paste" type="text" maxlength="${MAX_PASTE}`));
});

// ---------- N3: the address ----------
test('MP-08 the Google Maps address is built only from finite numbers on the globe', () => {
  assert.equal(mapsUrl(12.9716, 77.5946), 'https://www.google.com/maps/search/?api=1&query=12.9716,77.5946');
  assert.equal(mapsUrl(-33.8688, 151.2093), 'https://www.google.com/maps/search/?api=1&query=-33.8688,151.2093');
  assert.equal(mapsUrl(90, 180), 'https://www.google.com/maps/search/?api=1&query=90,180');
  for (const [a, b] of [[NaN, 1], [1, NaN], [Infinity, 1], [1, -Infinity], [91, 0], [-91, 0], [0, 181], [0, -181], ['12.9', '77.5'], ['1&x=2', 5], [null, null], [undefined, 5], [{}, []]]) assert.equal(mapsUrl(a, b), '', `${a}, ${b}`);
});

test('MP-09 the accuracy reads "±N m", rounded up, and nothing when it is missing or not a number', () => {
  assert.equal(accuracyText(12.3), '±13 m');
  assert.equal(accuracyText(0), '±0 m');
  for (const v of [null, undefined, NaN, -1, '5']) assert.equal(accuracyText(v), '', String(v));
});

// ---------- fake page ----------
class N {
  constructor(tag = 'x') { this.tag = tag; this.attrs = {}; this.kids = []; this.textContent = ''; this.value = ''; this.checked = true; this.hidden = false; this.dataset = {}; this.fns = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.fns[t] ??= []).push(f); }
  fire(t, ev = {}) { for (const f of this.fns[t] ?? []) f({ preventDefault() { ev.prevented = true; }, ...ev }); return ev; }
  focus() { document.activeElement = this; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  reset() {}
  all() { return this.kids.flatMap((k) => (typeof k === 'string' ? [] : [k, ...k.all()])); }
  text() { return this.textContent + this.kids.map((k) => (typeof k === 'string' ? k : k.text())).join(''); }
}
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const pageOf = () => new Proxy({}, { get: (o, k) => (o[k] ??= new N()) });

// ---------- dom.js: the link and the position bits ----------
test('MP-10 the link opens a new tab safely, names its place, and carries the address built from the numbers', async () => {
  globalThis.document = { createElement: (t) => new N(t) };
  const { mapsLink, positionBits } = await import('../js/dom.js');
  const a = mapsLink(12.9716, 77.5946, 'Head office');
  assert.equal(a.tag, 'a');
  assert.equal(a.href, 'https://www.google.com/maps/search/?api=1&query=12.9716,77.5946');
  assert.equal(a.target, '_blank');
  assert.equal(a.rel, 'noopener noreferrer');
  assert.equal(a.text(), 'View on Google Maps');
  assert.equal(a.attrs['aria-label'], 'View on Google Maps: Head office (opens in a new tab)', 'the visible words come first, then the place');
  assert.equal(mapsLink(NaN, 77, 'x'), '', 'no link from a bad number');
  assert.equal(mapsLink('12', '77', 'x'), '');
  const bits = positionBits(12.9716, 77.5946, 12.3, 'Asha, 16 Dec');
  assert.equal(bits.length, 2);
  assert.equal(bits[0].attrs['aria-label'], 'View on Google Maps: Asha, 16 Dec (opens in a new tab)');
  assert.equal(bits[1], ' ±13 m');
  assert.deepEqual(positionBits(null, null, null, 'x'), [], 'nothing when the fields are absent');
  assert.deepEqual(positionBits(undefined, undefined, 5, 'x'), []);
  assert.equal(positionBits(12, 77, null, 'x').length, 1, 'a position without an accuracy still gets the link');
});

// ---------- zones.js ----------
let page, calls;
const ZONES = [
  { id: 1, name: 'Head office', lat: 12.9716, lng: 77.5946, radius_m: 150, scope: 'everyone', active: true, created_by_name: 'Hari', can_edit: true },
  { id: 2, name: 'Site B', lat: 13.05, lng: 80.2, radius_m: 300, scope: 'everyone', active: false, created_by_name: 'Hari', can_edit: false },
];
beforeEach(() => {
  page = pageOf();
  globalThis.document = { activeElement: null, querySelector: (s) => page[s], createElement: (t) => new N(t) };
  calls = [];
  globalThis.__zn = { state: { me: { role: 'hr' } }, rpc: async (name, args) => { calls.push([name, args]); return name === 'get_zones' ? structuredClone(ZONES) : {}; } };
});
let n = 0;
async function zones() {
  const m = await import(`../js/zones.js?n=${n++}`);
  m.init();
  await m.show();
  await flush();
}
const rowLinks = () => page['#zone-table tbody'].all().filter((x) => x.tag === 'a');

test('ZM-01 every zone row has a "View on Google Maps" link: a new tab, noopener, the zone\'s own numbers, and its name in the accessible name', async () => {
  await zones();
  const links = rowLinks();
  assert.equal(links.length, 2);
  assert.equal(links[0].href, 'https://www.google.com/maps/search/?api=1&query=12.9716,77.5946');
  assert.equal(links[1].href, 'https://www.google.com/maps/search/?api=1&query=13.05,80.2');
  for (const [i, z] of ZONES.entries()) {
    assert.equal(links[i].target, '_blank');
    assert.equal(links[i].rel, 'noopener noreferrer');
    assert.equal(links[i].attrs['aria-label'], `View on Google Maps: ${z.name} (opens in a new tab)`);
  }
});

test('ZM-02 pasting numbers or a full link and pressing the button fills latitude and longitude, says so, and sends nothing to the server', async () => {
  await zones();
  calls.length = 0;
  page['#zone-paste'].value = '12.97160, 77.59460';
  page['#zone-paste-go'].fire('click');
  assert.equal(page['#zone-lat'].value, '12.9716');
  assert.equal(page['#zone-lng'].value, '77.5946');
  assert.match(page['#status'].textContent, /Latitude and longitude filled/);
  assert.equal(page['#alert'].textContent, '');
  assert.equal(page['#zone-paste'].value, '', 'the pasted text is cleared once used');
  page['#zone-paste'].value = 'https://www.google.com/maps/place/X/@1,2,15z/data=!3d13.0827!4d80.2707';
  page['#zone-paste-go'].fire('click');
  assert.deepEqual([page['#zone-lat'].value, page['#zone-lng'].value], ['13.0827', '80.2707']);
  assert.deepEqual(calls, [], 'nothing fetched, nothing saved');
});

test('ZM-03 Enter in the paste box fills the numbers and does not submit the zone form', async () => {
  await zones();
  page['#zone-paste'].value = '12.9716, 77.5946';
  const ev = page['#zone-paste'].fire('keydown', { key: 'Enter' });
  assert.equal(ev.prevented, true);
  assert.equal(page['#zone-lat'].value, '12.9716');
  const other = page['#zone-paste'].fire('keydown', { key: 'a' });
  assert.equal(other.prevented, undefined);
});

test('ZM-04 text that cannot be read changes nothing, says why in the alert, and puts focus back on the paste box', async () => {
  await zones();
  page['#zone-lat'].value = '5';
  page['#zone-lng'].value = '6';
  page['#zone-paste'].value = 'https://maps.app.goo.gl/AbC123';
  page['#zone-paste-go'].fire('click');
  assert.deepEqual([page['#zone-lat'].value, page['#zone-lng'].value], ['5', '6']);
  assert.match(page['#alert'].textContent, /right-click/i);
  assert.equal(document.activeElement, page['#zone-paste']);
  assert.equal(page['#zone-paste'].value, 'https://maps.app.goo.gl/AbC123', 'what was pasted stays so it can be corrected');
});

test('ZM-05 the paste box and its button are labelled and described in the page, and the zone form turns off autofill history for the paste', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<label class="field"><span>Paste from Google Maps<\/span><input id="zone-paste" type="text" maxlength="4000" autocomplete="off" aria-describedby="zone-paste-help"><\/label>/);
  assert.match(html, /<p id="zone-paste-help" class="note">[^<]*right-click[^<]*<\/p>/i);
  assert.match(html, /<button id="zone-paste-go" type="button" class="btn">Fill latitude and longitude<\/button>/);
});

// ---------- N7: HR's History ----------
test('MP-11 history rows carry the saved position, and nothing when the fields are absent', async () => {
  const { historyRows } = await import('../js/history-rules.js');
  const eve = { id: 'e1', full_name: 'Eve One', emp_code: 'E1', department: 'Site', worker_type: 'staff', doj: '2020-01-01', date_of_leaving: null };
  const day = (o) => ({ employee_id: 'e1', att_date: '2026-12-15', status: 'P', check_in: '2026-12-15T03:30:00Z', check_out: null, ...o });
  const [withPos] = historyRows({ people: [eve], days: [day({ in_lat: 12.9716, in_lng: 77.5946, in_accuracy_m: 20 })], from: '2026-12-15', to: '2026-12-15', today: '2026-12-17' });
  assert.deepEqual([withPos.inLat, withPos.inLng, withPos.inAcc], [12.9716, 77.5946, 20]);
  const [none] = historyRows({ people: [eve], days: [day({})], from: '2026-12-15', to: '2026-12-15', today: '2026-12-17' });
  assert.deepEqual([none.inLat, none.inLng, none.inAcc], [null, null, null]);
});

test('MP-12 History shows the link and "±N m" in the Check-in cell only when the row has a position; My attendance does the same for HR\'s own row', () => {
  const hist = readFileSync(new URL('../js/history.js', import.meta.url), 'utf8');
  assert.match(hist, /positionBits\(r\.inLat, r\.inLng, r\.inAcc, `\$\{r\.name\}, \$\{fmtDate\(r\.date\)\}`\)/);
  const my = readFileSync(new URL('../js/my.js', import.meta.url), 'utf8');
  assert.match(my, /el\('span', \{ class: 'block' \}, \.\.\.positionBits\(t\?\.in_lat, t\?\.in_lng, t\?\.in_accuracy_m, /);
});

test('MP-16 the "block" class that puts the position link on its own line really is display: block, for any element, not only muted text', () => {
  const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  assert.match(css, /(^|\n|\})\s*\.block\s*\{\s*display:\s*block;?\s*\}/, '.block { display: block }');
});

// ---------- Spec Q4: the help covers a phone too (worded from Google's own help page, "Search by latitude & longitude in Google Maps") ----------
test('MP-Q4a every message that cannot read the paste gives both ways: right-click on a computer, touch and hold until a red pin drops on a phone', () => {
  for (const text of ['https://maps.app.goo.gl/AbC123xyz', 'Near the main gate', '', 'x'.repeat(4001)]) {
    const { problem } = parseMapsText(text);
    assert.match(problem, /right-click/i, text.slice(0, 30));
    assert.match(problem, /On a phone, touch and hold the exact spot in Google Maps until a red pin drops/, text.slice(0, 30));
    assert.match(problem, /copy the numbers/, text.slice(0, 30));
  }
});

test('MP-Q4b a share link is said to be unreadable, by name, and the parsing is unchanged (it still fills in nothing)', () => {
  const r = parseMapsText('https://maps.app.goo.gl/AbC123xyz');
  assert.match(r.problem, /^Share links from Google Maps \(maps\.app\.goo\.gl\) cannot be read\. /);
  assert.equal(r.lat, undefined);
  assert.deepEqual(parseMapsText('12.9716, 77.5946'), { lat: 12.9716, lng: 77.5946 });
});

test('MP-Q4c the help under the paste box says both ways, and says where the numbers show on each phone (the search box on Android, the card on iPhone)', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const help = html.match(/<p id="zone-paste-help" class="note">([^<]*)<\/p>/)[1];
  assert.match(help, /right-click/i);
  assert.match(help, /On a phone, touch and hold the exact spot in Google Maps until a red pin drops/);
  assert.match(help, /Android[^.]*search box/);
  assert.match(help, /iPhone[^.]*card/);
  assert.match(help, /paste them here/i);
  assert.match(help, /full Google Maps link/);
});
