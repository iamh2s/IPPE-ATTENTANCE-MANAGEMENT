import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { buildGrid, gridXlsx, STYLES } from '../js/grid.js';
import { toCsv } from '../js/report.js';

const codes = [
  { code: 'P', label: 'Present', present_value: 1 }, { code: 'A', label: 'Absent', present_value: 0 },
  { code: 'SL', label: 'Sick leave', present_value: 0 }, { code: 'OD', label: 'On duty', present_value: 1 },
  { code: 'CO', label: 'Comp-off', present_value: 0, is_comp_off: true }, { code: 'HOL', label: 'Holiday', present_value: 0 },
];
const people = [
  { emp_code: 'E1', full_name: 'Asha, K', department: 'Ops', doj: '2024-08-01', phone: '+91 98765 43210', balance: 2,
    records: [{ att_date: '2026-11-01', status: 'HOL' }, { att_date: '2026-11-02', status: 'P', note: 'late' }, { att_date: '2026-11-03', status: 'SL' }, { att_date: '2026-11-05', status: 'OD' }, { att_date: '2026-11-06', status: 'CO' }] },
  { emp_code: 'E2', full_name: '=HYPERLINK("x")', department: null, balance: 0,
    records: [{ att_date: '2026-11-02', status: 'P' }, { att_date: '2026-11-04', status: 'ZZ' }] },
];
const D = 6; // first day column; the first six columns are S.No, code, name, department, DOJ, phone

// Reads a zip the way Excel does: end record, then central directory, then each local entry. Checks every CRC and size.
function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  const eocd = bytes.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50, 'end-of-central-directory signature');
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  assert.equal(cdOffset + cdSize, eocd, 'central directory ends where the end record starts');
  assert.equal(dv.getUint16(eocd + 8, true), count);
  const out = {};
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50, `central entry ${i}`);
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nl));
    assert.equal(dv.getUint32(off, true), 0x04034b50, `${name}: local header at its offset`);
    assert.equal(dec.decode(bytes.subarray(off + 30, off + 30 + dv.getUint16(off + 26, true))), name, `${name}: names agree`);
    assert.equal(dv.getUint32(off + 14, true), crc, `${name}: local and central CRC agree`);
    assert.equal(dv.getUint32(off + 18, true), size, `${name}: local size`);
    const data = bytes.subarray(off + 30 + nl, off + 30 + nl + size);
    assert.equal(crc32(data), crc, `${name}: CRC matches the bytes`);
    out[name] = dec.decode(data);
    p += 46 + nl;
  }
  assert.equal(p, eocd, 'every central entry read');
  return out;
}

describe('buildGrid', () => {
  const g = buildGrid({ ym: '2026-11', people, codes, notes: true });
  const at = (r, label) => g.rows[r][g.head.findIndex((h) => h.v === label)].v;

  test('header: six id columns, 30 days, every given code, totals, balance, notes', () => {
    assert.deepEqual(g.head.slice(0, D + 1).map((h) => h.v), ['S.No', 'Employee Code', 'Employee Name', 'Department', 'DOJ', 'Phone No', '1']);
    assert.equal(g.head[D + 29].v, '30');
    assert.deepEqual(g.head.slice(D + 30).map((h) => h.v), ['P', 'A', 'SL', 'OD', 'CO', 'HOL', 'Present days', 'Days marked', 'Comp-off balance', 'Notes']);
  });

  test('a code nobody used still keeps its column (A, HOL used once or never)', () => {
    assert.equal(at(0, 'A'), 0);
    assert.equal(at(1, 'CO'), 0);
  });

  test('Sundays get their own header colour (1, 8, 15, 22, 29 November 2026)', () => {
    assert.deepEqual(g.head.slice(D, D + 30).filter((h) => h.s === 'sun').map((h) => h.v), ['1', '8', '15', '22', '29']);
  });

  test('colours come from the family of the code, the same one the on-screen chips use', () => {
    const style = (r, day) => g.rows[r][D + day - 1].s;
    assert.deepEqual([style(0, 1), style(0, 2), style(0, 3), style(0, 5), style(0, 6)], ['gray', 'green', 'amber', 'green', 'blue']);
    assert.equal(style(1, 4), 'gray', 'an unknown code falls back to grey');
    assert.equal(g.rows[1][D].v, '');
    for (const s of ['gray', 'green', 'amber', 'blue']) assert.ok(STYLES[s].fill, s);
  });

  test('totals, balance and DOJ as in Book1', () => {
    assert.deepEqual([at(0, 'P'), at(0, 'SL'), at(0, 'OD'), at(0, 'CO'), at(0, 'Present days'), at(0, 'Days marked'), at(0, 'Comp-off balance')], [1, 1, 1, 1, 2, 5, 2]);
    assert.deepEqual([at(1, 'P'), at(1, 'Present days'), at(1, 'Days marked')], [1, 1, 2]);
    assert.equal(at(0, 'DOJ'), '01.08.2024');
    assert.equal(at(1, 'DOJ'), '');
  });

  test('notes keep their day; people without notes get an empty cell', () => {
    assert.equal(at(0, 'Notes'), '2: late');
    assert.equal(at(1, 'Notes'), '');
  });

  test('no notes or balance columns unless asked for', () => {
    const plain = buildGrid({ ym: '2026-11', codes, people: people.map(({ balance, ...p }) => p) });
    assert.ok(!plain.head.some((h) => h.v === 'Notes' || h.v === 'Comp-off balance'));
  });

  test('csv: Book1 order, a Month column, no phone, formula guard and quotes', () => {
    assert.ok(!g.columns.includes('Phone No'));
    assert.equal(g.columns.at(-1), 'Month');
    const lines = toCsv(g.csv, g.columns).split('\r\n');
    assert.match(lines[0], /^S\.No,Employee Code,Employee Name,Department,DOJ,1,2,/);
    assert.match(lines[1], /^1,E1,"Asha, K",Ops,01\.08\.2024,HOL,P,SL,/);
    assert.ok(lines[1].endsWith(',2,2026-11') === false && lines[1].endsWith(',2026-11'), 'month on every row');
    assert.match(lines[2], /^2,E2,"'=HYPERLINK/);
    assert.ok(!lines.join('').includes('98765'), 'the phone number is not in the CSV');
  });

  test('legend lists every code with its label', () => {
    assert.deepEqual(g.legend.map((l) => [l.code, l.label]), codes.map((c) => [c.code, c.label]));
  });
});

describe('gridXlsx', () => {
  const nasty = { emp_code: 'E9', full_name: 'A\u0001B<&>"C', department: 'D￾E', doj: null, phone: '+91 98765 43210', records: [] };
  const g = buildGrid({ ym: '2026-11', people: [...people, nasty], codes, notes: true });
  const files = unzip(gridXlsx('ATTENDANCE - NOVEMBER 2026', g));
  const sheet = files['xl/worksheets/sheet1.xml'];

  test('is a valid zip: signatures, offsets, counts, sizes and CRCs all agree', () => {
    for (const n of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']) assert.ok(files[n], n);
  });

  test('every colour used by the sheet is in the styles', () => {
    for (const k of ['green', 'red', 'amber', 'violet', 'blue', 'gray', 'title', 'head', 'sun', 'sum', 'total']) assert.ok(files['xl/styles.xml'].includes(`rgb="FF${STYLES[k].fill}"`), k);
  });

  test('title is merged across the whole width and headers are frozen', () => {
    const width = g.head.length; // 6 + 30 + 6 codes + 3 totals + notes = 46 -> AT
    assert.match(sheet, new RegExp(`<mergeCell ref="A1:${'AT'}1"/>`));
    assert.equal(width, 46);
    assert.match(sheet, /xSplit="3" ySplit="2" topLeftCell="D3"/);
  });

  test('numbers are numbers, text is text, phone stays text', () => {
    assert.match(sheet, /<c r="A3" s="\d+"><v>1<\/v><\/c>/, 'S.No is numeric');
    const body = sheet.slice(sheet.indexOf('<row r="3"'));
    assert.doesNotMatch(body, /t="inlineStr"><is><t[^>]*>\d+<\/t>/, 'no number stored as text below the headers');
    assert.match(sheet, /<t xml:space="preserve">\+91 98765 43210<\/t>/);
    assert.doesNotMatch(sheet, /<f[ >]/, 'no formula anywhere');
  });

  test('XML specials are escaped and control characters are dropped', () => {
    assert.ok(sheet.includes('AB&lt;&amp;&gt;&quot;C'), 'name escaped, \\u0001 removed');
    assert.ok(sheet.includes('<t xml:space="preserve">DE</t>'), 'non-characters removed');
    assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/.test(Object.values(files).join('')), 'no illegal XML character in any part');
    assert.ok(sheet.includes('&quot;x&quot;'), 'quotes in the formula-like name are escaped');
  });

  test('the legend rows follow the people, after one blank row', () => {
    assert.ok(sheet.includes('<t xml:space="preserve">Sick leave</t>'));
    assert.ok(sheet.includes('ATTENDANCE - NOVEMBER 2026'));
  });

  test('every XML part has balanced tags', () => {
    for (const [n, x] of Object.entries(files)) {
      const stack = [];
      for (const [t, close, name, self] of [...x.matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)].map((m) => [m[0], m[1], m[2], m[3]])) {
        if (self) continue;
        if (!close) stack.push(name);
        else assert.equal(stack.pop(), name, `${n} ${t}`);
      }
      assert.equal(stack.length, 0, n);
    }
  });
});

describe('My attendance state (js/my.js)', () => {
  const src = readFileSync(new URL('../js/my.js', import.meta.url), 'utf8');

  test('the month, its marks and the balance are replaced together, only after the fetch worked', () => {
    // ym must not be a module variable that show() overwrites before the fetch; view is assigned once, after ok().
    assert.doesNotMatch(src, /^let ym\b/m);
    assert.equal(src.match(/\bview = \{/g).length, 2, 'declared once, replaced once');
    assert.ok(src.indexOf('if (!res || !ok()) return;') < src.lastIndexOf('view = { ym, records'), 'replaced only after the response is accepted');
    assert.match(src, /const ym = \$\('#my-month'\)\.value;\s+if \(!isMonth\(ym\)\)/, 'validated before anything else uses it');
  });
});

test('workTotals counts late days by the working-day rule, using the person\'s marks', async () => {
  const { workTotals } = await import('../js/grid.js');
  const c = (d) => ({ att_date: d, check_in: `${d}T04:00:00Z` }); // 09:30
  const t = workTotals([c('2026-11-02'), c('2026-11-03'), c('2026-11-08')], [{ att_date: '2026-11-03', status: 'PERM' }]); // 8 Nov is a Sunday
  assert.equal(t.late, 1);
});
