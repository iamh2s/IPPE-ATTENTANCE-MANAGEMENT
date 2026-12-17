// Minimal .xlsx writer: one sheet, text and number cells, fills, a merged title, frozen headers. No dependencies, no formulas.
// Returns the file as a Uint8Array; dom.js turns it into a download. Zip entries are stored, not compressed (a month is a few KB).

const enc = new TextEncoder();
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// Characters XML 1.0 cannot hold are dropped; the rest is escaped.
const esc = (s) =>
  String(s)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const colName = (i) => {
  let s = '';
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nm = enc.encode(name);
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(12, 0x21, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nm.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(14, 0x21, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, nm.length, true);
    ch.setUint32(42, offset, true);
    parts.push(new Uint8Array(lh.buffer), nm, data);
    central.push(new Uint8Array(ch.buffer), nm);
    offset += 30 + nm.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

// rows: [[{ v, s }]] where s names an entry of `styles` ({ fill, color, bold, size, align } as hex or flags).
// First row is merged across the whole width (the title). widths: characters per column. freeze: [columns, rows].
// More than one sheet: pass `sheets: [{ sheet, rows, widths, freeze, title }]` instead of rows/widths/freeze/sheet. title false: the first row is not merged (a header row).
export function toXlsx({ rows, styles, widths, freeze = [0, 0], sheet = 'Sheet1', title = true, sheets = [{ rows, widths, freeze, sheet, title }] }) {
  const keys = Object.keys(styles);
  const idx = new Map(keys.map((k, i) => [k, i + 1])); // 0 is the plain default style
  const fonts = ['<font><sz val="11"/><name val="Calibri"/></font>'];
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>'];
  const fmts = [...new Set(keys.map((k) => styles[k].fmt).filter(Boolean))]; // a style's `fmt` is an Excel number format such as 'h:mm AM/PM'; the cell value is then a number (a time is a fraction of a day)
  for (const k of keys) {
    const s = styles[k];
    fonts.push(`<font>${s.bold ? '<b/>' : ''}<sz val="${s.size ?? 11}"/>${s.color ? `<color rgb="FF${s.color}"/>` : ''}<name val="Calibri"/></font>`);
    if (s.fill) fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/><bgColor indexed="64"/></patternFill></fill>`);
    const fillId = s.fill ? fills.length - 1 : 0;
    xfs.push(`<xf numFmtId="${s.fmt ? 164 + fmts.indexOf(s.fmt) : 0}" fontId="${fonts.length - 1}" fillId="${fillId}" borderId="1"${s.fmt ? ' applyNumberFormat="1"' : ''} applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${s.align ?? 'left'}" vertical="center"/></xf>`);
  }
  const styleXml = `${X}<styleSheet ${NS}>${fmts.length ? `<numFmts count="${fmts.length}">${fmts.map((c, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(c)}"/>`).join('')}</numFmts>` : ''}<fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills>` +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left style="thin"><color rgb="FFC9CCD1"/></left><right style="thin"><color rgb="FFC9CCD1"/></right><top style="thin"><color rgb="FFC9CCD1"/></top><bottom style="thin"><color rgb="FFC9CCD1"/></bottom><diagonal/></border></borders>' +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs></styleSheet>`;

  const sheetXmls = sheets.map(({ rows, widths, freeze = [0, 0], title = true }) => {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const body = rows
    .map((r, y) => {
      const cells = r.map((c, x) => {
        const ref = colName(x) + (y + 1);
        const s = idx.get(c.s) ?? 0;
        if (typeof c.v === 'number' && Number.isFinite(c.v)) return `<c r="${ref}" s="${s}"><v>${c.v}</v></c>`;
        if (c.v === '' || c.v == null) return `<c r="${ref}" s="${s}"/>`;
        return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`;
      });
      return `<row r="${y + 1}"${y === 0 ? ' ht="24" customHeight="1"' : ''}>${cells.join('')}</row>`;
    })
    .join('');
  const [fc, fr] = freeze;
  const pane = fc || fr
    ? `<sheetViews><sheetView workbookViewId="0"><pane ${fc ? `xSplit="${fc}" ` : ''}${fr ? `ySplit="${fr}" ` : ''}topLeftCell="${colName(fc)}${fr + 1}" activePane="${fc && fr ? 'bottomRight' : fc ? 'topRight' : 'bottomLeft'}" state="frozen"/></sheetView></sheetViews>`
    : '';
  return `${X}<worksheet ${NS}>${pane}<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${body}</sheetData>${title ? `<mergeCells count="1"><mergeCell ref="A1:${colName(width - 1)}1"/></mergeCells>` : ''}</worksheet>`;

  });

  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const files = [
    ['[Content_Types].xml', `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${X}<workbook ${NS} xmlns:r="${rel}"><sheets>${sheets.map((x, i) => `<sheet name="${esc(x.sheet ?? 'Sheet' + (i + 1)).slice(0, 31)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', styleXml],
    ...sheetXmls.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
  ].map(([name, text]) => ({ name, data: enc.encode(text) }));
  return zip(files);
}
