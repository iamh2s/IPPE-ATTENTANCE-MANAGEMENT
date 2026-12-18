// People import (slice H1): choose an .xlsx or .csv file, see a preview of every row, save in one call (import_employees).
// The file is read in the browser and kept in memory only; nothing is sent until HR presses Save, and the server checks everything again.
import { rpc, state, loadProfiles } from './api.js';
import { $, el, run, say, fail, errorText, today, downloadXlsx } from './dom.js';
import { readXlsx } from './xlsx-read.js';
import { checkImport, parseCsv } from './import-rules.js';
import { toXlsx } from './xlsx.js';

let result = null; // the last preview
let onSaved = () => {};

const STATUS = { new: 'New', changed: 'Changed', unchanged: 'Unchanged', error: 'Error' };
const COLS = ['emp_code', 'full_name', 'email', 'department', 'phone', 'doj', 'wfh', 'worker type'];

export function init(saved) {
  onSaved = saved;
  $('#imp-file').addEventListener('change', pick);
  $('#imp-template').addEventListener('click', template);
  $('#imp-save').addEventListener('click', save);
}

// The current list in the same columns the import reads, so "download, edit, choose the file" is the easy path. Text cells keep leading zeros.
function template() {
  const text = (v, s = 'cell') => ({ v: v ?? '', s });
  const rows = [
    [text('IPPE people', 'title'), ...COLS.slice(1).map(() => text('', 'title'))],
    COLS.map((c) => text(c, 'head')),
    ...state.profiles.map((p) => [p.emp_code, p.full_name, p.email, p.department, p.phone, p.doj, p.wfh_eligible ? 'yes' : 'no', p.worker_type === 'labour' ? 'Labour' : 'Admin'].map((v) => text(v))),
  ];
  downloadXlsx(`people-${today()}.xlsx`, toXlsx({ rows, styles: { title: { bold: true, size: 14 }, head: { bold: true, fill: 'E6EAF0' }, cell: {} }, widths: [14, 28, 34, 20, 16, 14, 8, 12], freeze: [0, 2], sheet: 'People' }));
}

async function pick() {
  const file = $('#imp-file').files[0];
  clear();
  if (!file) return;
  await run(async () => {
    let rows, formulas = [], date1904 = false;
    try {
      if (/\.csv$/i.test(file.name)) rows = parseCsv(await file.text());
      else if (/\.xlsx$/i.test(file.name)) ({ rows, formulas, date1904 } = await readXlsx(new Uint8Array(await file.arrayBuffer())));
      else return fail('Choose an Excel file (.xlsx) or a CSV file. Older .xls files: save as .xlsx first.');
    } catch (e) {
      return fail(e.importProblem ? e.message : 'This file could not be read. Save it as an Excel Workbook (.xlsx) and try again.');
    }
    result = checkImport({ rows, people: state.profiles, today: today(), formulas, date1904, departments: state.departments, owner: !!state.me.is_owner });
    if (result.problem) return fail(result.problem);
    draw();
  }, $('#sec-people'));
}

function clear() {
  result = null;
  $('#imp-banner').replaceChildren();
  $('#imp-table tbody').replaceChildren();
  $('#imp-preview').hidden = true;
  $('#imp-save').hidden = true;
}

function draw() {
  const r = result;
  $('#imp-preview').hidden = false;
  const banner = [];
  if (r.ignored.length) banner.push(`Not used: ${r.ignored.join(', ')}.`);
  if (r.inPeople.length) banner.push(`${r.inPeople.join(', ')}: set this in People. An import never changes roles, teams or who is active.`);
  $('#imp-banner').replaceChildren(...banner.map((t) => el('p', { class: 'note' }, t)));
  const c = r.counts;
  $('#imp-count').textContent = `${c.new} new, ${c.changed} changed, ${c.unchanged} unchanged, ${c.error} with errors`;
  $('#imp-table tbody').replaceChildren(
    ...r.items.map((it) =>
      el(
        'tr',
        { class: it.status === 'error' ? 'bad' : '' },
        el('td', {}, String(it.row)),
        el('th', { scope: 'row' }, it.name || it.code),
        el('td', {}, it.code),
        el('td', {}, it.email),
        el('td', {}, el('span', { class: 'pill', 'data-on': it.status === 'error' ? '0' : '1' }, STATUS[it.status])),
        el('td', {}, ...[...it.errors, ...it.changes.map((x) => `${x.field}: ${x.from || 'empty'} → ${x.to}`), ...it.notes].flatMap((t) => [el('div', {}, t)])),
      ),
    ),
  );
  $('#imp-save').hidden = !r.canSave;
  if (r.canSave) $('#imp-save').textContent = `Save ${r.payload.length} ${r.payload.length === 1 ? 'change' : 'changes'}`;
  say(c.error ? `${c.error} ${c.error === 1 ? 'row has' : 'rows have'} errors. Fix them in the file and choose it again. Nothing was saved.` : r.canSave ? 'Check the preview, then save.' : 'Nothing to change: every row is unchanged.', c.error ? undefined : 'info');
}

async function save() {
  const sent = result?.payload;
  if (!sent?.length) return;
  await run(async () => {
    try {
      const done = await rpc('import_employees', { p: sent });
      await loadProfiles().catch(() => {});
      clear();
      $('#imp-file').value = '';
      onSaved();
      say(`Saved: ${done.created} added, ${done.updated} changed, ${done.unchanged} unchanged.`);
    } catch (e) {
      const row = /^row (\d+)/i.exec(e?.detail ?? '')?.[1]; // the server names the first bad row; nothing was saved
      fail(row ? `Row ${row}: ${errorText(e)} Nothing was saved.` : e);
    }
  }, $('#sec-people'));
}
