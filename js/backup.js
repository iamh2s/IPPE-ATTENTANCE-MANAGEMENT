// Slice N: HR's full backup. One button downloads every table (export_all) as one Excel workbook, one sheet per table.
// The call is audited by the server (export_all, with the row count per table). Only HR can call it, and only HR sees the button.
import { rpc } from './api.js';
import { $, say, today, onExport, downloadXlsx } from './dom.js';
import { backupFile } from './backup-rules.js';

export function init() {
  onExport($('#bk-btn'), async () => {
    const data = await rpc('export_all', {});
    const total = Object.values(data).reduce((a, rows) => a + rows.length, 0);
    downloadXlsx(`ippe-backup-${today()}.xlsx`, backupFile(data, today()));
    say(`Backup downloaded: ${total} rows in ${Object.keys(data).length} tables. This was recorded in the audit log. Keep the file private: it holds everyone's data.`);
  });
}
