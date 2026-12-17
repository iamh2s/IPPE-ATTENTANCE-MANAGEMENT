// Reads the first sheet of an .xlsx file in the browser: no dependency, no DOMParser (so no DTD or entity expansion), no formula is evaluated.
// Pure (needs only DecompressionStream, which Node has too), so tests run it. Returns text cells; the caller decides what a column means.

export const MAX_FILE = 5 * 1024 * 1024; // bytes in the file
export const MAX_INFLATED = 50 * 1024 * 1024; // bytes after inflating, all parts together (zip bomb)
const OLD_OFFICE = [0xd0, 0xcf, 0x11, 0xe0]; // .xls and password-protected workbooks

const dec = new TextDecoder('utf-8');
const fail = (message) => Object.assign(new Error(message), { importProblem: true });

const NOT_XLSX = 'Save it as an Excel Workbook (.xlsx) without a password.';

/** The zip's entries by name: { method, offset, size }. Reads the central directory only. */
function entries(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw fail(NOT_XLSX);
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || v.getUint32(p, true) !== 0x02014b50) throw fail(NOT_XLSX);
    const len = v.getUint16(p + 28, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + len));
    out.set(name, { method: v.getUint16(p + 10, true), compressed: v.getUint32(p + 20, true), offset: v.getUint32(p + 42, true) });
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

/** The bytes of one entry. `budget.left` shrinks by what was really inflated (the header's size is never trusted). */
async function inflate(b, e, budget) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (e.offset + 30 > b.length || v.getUint32(e.offset, true) !== 0x04034b50) throw fail(NOT_XLSX);
  const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
  const raw = b.subarray(start, start + e.compressed);
  if (e.method === 0) {
    if ((budget.left -= raw.length) < 0) throw fail('This file is too large to read.');
    return raw;
  }
  if (e.method !== 8) throw fail(NOT_XLSX);
  const source = new ReadableStream({ start: (c) => { c.enqueue(raw); c.close(); } });
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((budget.left -= value.length) < 0) {
        await reader.cancel();
        throw fail('This file is too large to read.');
      }
      chunks.push(value);
    }
  } catch (e) {
    throw e.importProblem ? e : fail(NOT_XLSX); // a damaged stream
  }
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, t) => {
    if (t[0] !== '#') return ENT[t];
    const cp = t[1] === 'x' ? parseInt(t.slice(2), 16) : Number(t.slice(1));
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
  });

const text = (xml) => {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw fail('This file has parts the app will not read.');
  return xml;
};

// All <t> texts of one <si> or <is>, phonetic runs (<rPh>) left out.
const runs = (xml) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');

const attr = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** 'AB12' -> column index 27 */
const colOf = (ref) => [...ref.replace(/\d+/g, '')].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;

// A number cell as text: whole numbers lose ".0" so 9840012345 and 1001 survive.
const numText = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && Number.isInteger(n) ? String(n) : v.trim();
};

/**
 * bytes: Uint8Array of the file. Returns { rows: string[][] (first sheet, '' for empty cells), formulas: ['B7', ...], date1904 }.
 * Throws an Error with importProblem = true and a sentence for the person.
 */
export async function readXlsx(bytes) {
  if (bytes.length > MAX_FILE) throw fail('This file is over 5 MB. Remove unused rows and columns, then try again.');
  if (OLD_OFFICE.every((x, i) => bytes[i] === x)) throw fail(NOT_XLSX);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw fail(NOT_XLSX);
  const files = entries(bytes);
  const budget = { left: MAX_INFLATED };
  const get = async (name) => {
    const e = files.get(name);
    if (!e) return null;
    return dec.decode(await inflate(bytes, e, budget));
  };

  const types = await get('[Content_Types].xml');
  if (types == null) throw fail(NOT_XLSX);
  if (/macroEnabled/i.test(types)) throw fail('Macro-enabled workbooks are not read. Save a copy as an Excel Workbook (.xlsx).');

  const book = text((await get('xl/workbook.xml')) ?? '');
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(book);
  const sheetTag = /<sheet\b[^>]*>/.exec(book)?.[0] ?? '';
  const rid = /r:id="([^"]*)"/.exec(sheetTag)?.[1];
  const rels = text((await get('xl/_rels/workbook.xml.rels')) ?? '');
  let target = 'worksheets/sheet1.xml';
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) if (attr(m[0], 'Id') === rid && attr(m[0], 'Target')) target = attr(m[0], 'Target');
  const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const sheet = text((await get(path)) ?? '');
  if (!sheet) throw fail('The first sheet is empty.');

  const shared = [];
  const sst = await get('xl/sharedStrings.xml');
  if (sst) for (const m of text(sst).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) shared.push(m[1] == null ? '' : runs(m[1]));

  const rows = [];
  const formulas = [];
  let nextRow = 0;
  for (const rm of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(rm[1], 'r')) - 1;
    const y = Number.isInteger(r) && r >= 0 ? r : nextRow;
    nextRow = y + 1;
    if (y > 100000) throw fail('This sheet has too many rows.');
    const cells = (rows[y] = rows[y] ?? []);
    let nextCol = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], 'r');
      const x = ref ? colOf(ref) : nextCol;
      nextCol = x + 1;
      const body = cm[2] ?? '';
      const kind = attr(cm[1], 't');
      const label = ref ?? `${String.fromCharCode(65 + x)}${y + 1}`;
      if (/<f\b/.test(body)) { formulas.push(label); cells[x] = ''; continue; } // never evaluated, never trusted
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let out = '';
      if (kind === 'inlineStr') out = runs(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      else if (v != null && kind === 's') out = shared[Number(v)] ?? '';
      else if (v != null && (kind === 'str' || kind === 'e')) out = decode(v);
      else if (v != null && kind === 'b') out = v === '1' ? 'TRUE' : 'FALSE';
      else if (v != null) out = numText(decode(v));
      cells[x] = out.trim();
    }
  }
  for (let y = 0; y < rows.length; y++) rows[y] = Array.from(rows[y] ?? [], (c) => c ?? '');
  return { rows, formulas, date1904 };
}

/** Excel serial number -> 'YYYY-MM-DD' (1900 system with its leap-year quirk, or 1904). '' when it is not a plausible date. */
export function serialToDate(n, date1904 = false) {
  const s = Number(n);
  if (!Number.isFinite(s) || s < 1 || s > 2958465) return '';
  const days = Math.floor(s);
  const ms = date1904 ? Date.UTC(1904, 0, 1) + days * 864e5 : Date.UTC(1899, 11, 30) + (days >= 61 ? days : days + 1) * 864e5;
  return new Date(ms).toISOString().slice(0, 10);
}
