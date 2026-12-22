// Slice N rules: the export_all reply as one workbook, one sheet per table. Pure (no DOM, no network).
import { toXlsx } from './xlsx.js';

const CELL_MAX = 32000; // Excel holds 32,767 characters in a cell
const STYLES = { title: { bold: true, size: 14 }, head: { bold: true, fill: 'E6EAF0' }, cell: {} };

// A stored value as a cell: numbers stay numbers, null is empty, everything else is text (so '0012' and '=1+1' stay as typed).
const cell = (v) => {
  if (v === null || v === undefined) return { v: '', s: 'cell' };
  if (typeof v === 'number') return { v, s: 'cell' };
  const t = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return { v: t.slice(0, CELL_MAX), s: 'cell' };
};

/** data: the export_all reply { table: [rows] }. Returns the sheets for toXlsx: an info sheet, then one per table in the server's order. */
export function backupSheets(data, day, year = null) {
  const tables = Object.entries(data);
  const info = [
    [{ v: 'IPPE attendance backup', s: 'title' }, { v: '', s: 'title' }],
    [{ v: 'Made on', s: 'head' }, { v: day, s: 'cell' }],
    ...(year ? [[{ v: 'Records of year', s: 'head' }, { v: year, s: 'cell' }], [{ v: 'Check-ins and the audit log are not in this file. They are in the nightly Google Drive backup.', s: 'cell' }]] : []),
    [{ v: 'Table', s: 'head' }, { v: 'Rows', s: 'head' }],
    ...tables.map(([name, rows]) => [{ v: name, s: 'cell' }, { v: rows.length, s: 'cell' }]),
  ];
  return [
    { sheet: 'Backup info', rows: info, widths: [28, 14], title: false },
    ...tables.map(([name, rows]) => {
      const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      const body = keys.length
        ? [keys.map((k) => ({ v: k, s: 'head' })), ...rows.map((r) => keys.map((k) => cell(r[k])))]
        : [[{ v: '(no rows)', s: 'cell' }]];
      return { sheet: name, rows: body, widths: keys.map(() => 18), freeze: [0, 1], title: false };
    }),
  ];
}

export const backupFile = (data, day, year) => toXlsx({ styles: STYLES, sheets: backupSheets(data, day, year) });
