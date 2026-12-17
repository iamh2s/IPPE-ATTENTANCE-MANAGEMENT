// js/xlsx-read.js: reads the first sheet of an .xlsx; refuses what the spec says; never evaluates a formula.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readXlsx, serialToDate, MAX_FILE } from '../js/xlsx-read.js';
import { toXlsx } from '../js/xlsx.js';

const enc = new TextEncoder();
const crcT = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

async function deflate(data) {
  const out = [];
  const reader = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw')).getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; out.push(value); }
  const all = new Uint8Array(out.reduce((a, c) => a + c.length, 0));
  let at = 0; for (const c of out) { all.set(c, at); at += c.length; }
  return all;
}

// A zip with deflated entries, like Excel writes. files: { name: text }
async function zipDeflated(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nm = enc.encode(name), raw = enc.encode(text), comp = await deflate(raw);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(8, 8, true); lh.setUint32(14, crc(raw), true); lh.setUint32(18, comp.length, true); lh.setUint32(22, raw.length, true); lh.setUint16(26, nm.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(10, 8, true); ch.setUint32(16, crc(raw), true); ch.setUint32(20, comp.length, true); ch.setUint32(24, raw.length, true); ch.setUint16(28, nm.length, true); ch.setUint32(42, offset, true);
    parts.push(new Uint8Array(lh.buffer), nm, comp); central.push(new Uint8Array(ch.buffer), nm);
    offset += 30 + nm.length + comp.length;
  }
  const cd = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, central.length / 2, true); end.setUint16(10, central.length / 2, true); end.setUint32(12, cd, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let at = 0; for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const book = (extra = '') => ({
  '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
  'xl/workbook.xml': `<workbook ${NS}><workbookPr${extra}/><sheets><sheet name="People" sheetId="1" r:id="rId7"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="x/worksheet" Target="worksheets/sheet9.xml"/></Relationships>',
});

test('XR-01 reads a file our own writer made (stored entries): text and numbers, with the title row first', async () => {
  const file = toXlsx({ rows: [[{ v: 'Title', s: 'h' }, { v: '', s: 'h' }], [{ v: 'emp_code', s: 'h' }, { v: 'phone', s: 'h' }], [{ v: '0012', s: 'h' }, { v: 9840012345, s: 'h' }]], styles: { h: {} }, widths: [10, 10] });
  const { rows, formulas } = await readXlsx(file);
  assert.deepEqual(rows[1], ['emp_code', 'phone']);
  assert.deepEqual(rows[2], ['0012', '9840012345']);
  assert.deepEqual(formulas, []);
});

test('XR-02 reads a deflated file the way Excel writes it: shared strings, numbers as text, Tamil and Hindi, entities, rich text', async () => {
  const sheet = `<worksheet ${NS}><sheetData>` +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row>' +
    '<row r="2"><c r="A2"><v>1001</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>9840012345.0</v></c><c r="D2" t="inlineStr"><is><t>R &amp; D</t></is></c></row>' +
    '</sheetData></worksheet>';
  const sst = `<sst ${NS}><si><t>emp_code</t></si><si><t>full_name</t></si><si><r><t>depa</t></r><r><t>rtment</t></r></si><si><t>தமிழ் हिन्दी</t></si></sst>`;
  const file = await zipDeflated({ ...book(), 'xl/worksheets/sheet9.xml': sheet, 'xl/sharedStrings.xml': sst });
  const { rows } = await readXlsx(file);
  assert.deepEqual(rows[0], ['emp_code', 'full_name', '', 'department']);
  assert.deepEqual(rows[1], ['1001', 'தமிழ் हिन्दी', '9840012345', 'R & D']);
});

test('XR-03 a formula cell is listed and its cached value is not used', async () => {
  const sheet = `<worksheet ${NS}><sheetData><row r="1"><c r="A1"><v>5</v></c><c r="B1"><f>A1*2</f><v>10</v></c></row></sheetData></worksheet>`;
  const { rows, formulas } = await readXlsx(await zipDeflated({ ...book(), 'xl/worksheets/sheet9.xml': sheet }));
  assert.deepEqual(formulas, ['B1']);
  assert.deepEqual(rows[0], ['5', '']);
});

test('XR-04 refuses: over 5 MB, not a zip, an old or password-protected workbook, a DOCTYPE, a macro workbook', async () => {
  await assert.rejects(readXlsx(new Uint8Array(MAX_FILE + 1)), /over 5 MB/);
  await assert.rejects(readXlsx(enc.encode('a,b\n1,2\n')), /Excel Workbook/);
  await assert.rejects(readXlsx(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0])), /without a password/);
  const sheet = `<!DOCTYPE x [<!ENTITY a "b">]><worksheet ${NS}><sheetData/></worksheet>`;
  await assert.rejects(readXlsx(await zipDeflated({ ...book(), 'xl/worksheets/sheet9.xml': sheet })), /parts the app will not read/);
  const macro = { ...book(), '[Content_Types].xml': '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>', 'xl/worksheets/sheet9.xml': `<worksheet ${NS}/>` };
  await assert.rejects(readXlsx(await zipDeflated(macro)), /Macro-enabled/);
});

test('XR-05 a zip that inflates past the budget is stopped while streaming', async () => {
  const big = `<worksheet ${NS}><sheetData>${'<row r="1"><c r="A1"><v>1</v></c></row>'.repeat(1)}</sheetData></worksheet><!--${' '.repeat(52 * 1024 * 1024)}-->`;
  const file = await zipDeflated({ ...book(), 'xl/worksheets/sheet9.xml': big });
  assert.ok(file.length < MAX_FILE, 'the bomb is small on disk: ' + file.length);
  await assert.rejects(readXlsx(file), /too large to read/);
});

test('XR-06 a damaged stream is a plain refusal, not a crash', async () => {
  const file = await zipDeflated({ ...book(), 'xl/worksheets/sheet9.xml': `<worksheet ${NS}><sheetData/></worksheet>` });
  file.fill(0xff, 40, 60); // inside the first entry's data
  await assert.rejects(readXlsx(file), (e) => e.importProblem === true);
});

test('XR-07 Excel serial dates: 1900 system (with its leap-year quirk) and 1904', () => {
  assert.equal(serialToDate(45000), '2023-03-15');
  assert.equal(serialToDate(61), '1900-03-01');
  assert.equal(serialToDate(43000), '2017-09-22');
  assert.equal(serialToDate(43000, true), '2021-09-23');
  assert.equal(serialToDate('abc'), '');
  assert.equal(serialToDate(0), '');
});
