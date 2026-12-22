// Slice N: HR's backup. One button downloads every table (export_all) as one Excel workbook, one sheet per table, for one year of records.
// The call is audited by the server (export_all, with the row count per table). Only HR can call it, and only HR sees the button.
import { rpc } from './api.js';
import { $, el, say, today, onExport, downloadXlsx } from './dom.js';
import { backupFile } from './backup-rules.js';

const FIRST_YEAR = 2026; // the app's first year

export function init() {
  const now = Number(today().slice(0, 4));
  const pick = $('#bk-year');
  pick.replaceChildren(...Array.from({ length: now - FIRST_YEAR + 1 }, (_, i) => el('option', { value: String(now - i) }, String(now - i))));
  pick.value = String(now);
  onExport($('#bk-btn'), async () => {
    const year = Number(pick.value);
    const data = await rpc('export_all', { p_year: year });
    const total = Object.values(data).reduce((a, rows) => a + rows.length, 0);
    downloadXlsx(`ippe-backup-${year}-${today()}.xlsx`, backupFile(data, today(), year));
    say(`Backup of ${year} downloaded: ${total} rows in ${Object.keys(data).length} tables. This was recorded in the audit log. Keep the file private: it holds everyone's data.`);
  });
}
