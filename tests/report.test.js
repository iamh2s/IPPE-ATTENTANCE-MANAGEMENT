// Tests for js/report.js, written against docs/CONTRACT.md section 10.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { buildGrid } from '../js/grid.js';
import { isSunday, isOffDay, summarizeMonth, compOffBalance, toCsv } from '../js/report.js';

const REPORT_URL = new URL('../js/report.js', import.meta.url).href;

// Status codes as in the contract seed (present_value may arrive as a string from Postgres numeric).
const CODES = [
  { code: 'P', present_value: 1, is_comp_off: false },
  { code: 'A', present_value: 0, is_comp_off: false },
  { code: 'WFH', present_value: 1, is_comp_off: false },
  { code: 'OD', present_value: 1, is_comp_off: false },
  { code: 'PERM', present_value: 1, is_comp_off: false },
  { code: 'HL', present_value: 0.5, is_comp_off: false },
  { code: 'CL', present_value: 0, is_comp_off: false },
  { code: 'SL', present_value: 0, is_comp_off: false },
  { code: 'LOP', present_value: 0, is_comp_off: false },
  { code: 'CO', present_value: 0, is_comp_off: true },
  { code: 'HOL', present_value: 0, is_comp_off: false },
];
const rec = (att_date, status) => ({ att_date, status });

// 2026-12-13 is a Sunday (checked below), so 12-06 / 12-20 / 12-27 are Sundays too.
const SUN = ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27'];
const MON = '2026-12-14';

describe('isSunday', () => {
  test('true for a Sunday, false for the other six days', () => {
    assert.equal(isSunday('2026-12-13'), true);
    for (const d of ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']) {
      assert.equal(isSunday(d), false, d);
    }
  });

  test('leap day, year boundaries and century dates', () => {
    assert.equal(isSunday('2028-02-29'), false); // Tuesday
    assert.equal(isSunday('2028-01-02'), true);
    assert.equal(isSunday('2026-12-31'), false); // Thursday
    assert.equal(isSunday('2027-01-03'), true);
    assert.equal(isSunday('2000-01-02'), true);
  });

  // Reference weekday by integer arithmetic only (days since 1970-01-01, a Thursday): no Date, so no timezone.
  const daysFromCivil = (y, m, d) => {
    y -= m <= 2 ? 1 : 0;
    const era = Math.floor(y / 400);
    const yoe = y - era * 400;
    const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  };
  const refIsSunday = (y, m, d) => (((daysFromCivil(y, m, d) + 4) % 7) + 7) % 7 === 0;

  test('matches an arithmetic reference for every day of 2024-2028', () => {
    const dim = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
    let n = 0;
    for (let y = 2024; y <= 2028; y++)
      for (let m = 1; m <= 12; m++)
        for (let d = 1; d <= dim(y, m); d++) {
          const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          assert.equal(isSunday(s), refIsSunday(y, m, d), s);
          n++;
        }
    assert.equal(n, 1827);
  });

  // Timezone safety: run the same check in child processes with TZ set. A parser that uses local time
  // (new Date(y, m, d).getUTCDay() or new Date(s).getDay()) fails in at least one of these zones.
  const ZONES = [
    ['UTC', 0],
    ['Asia/Kolkata', -330], // the owner's zone (IST)
    ['America/Los_Angeles', 480],
    ['Pacific/Kiritimati', -840], // UTC+14
    ['Pacific/Pago_Pago', 660], // UTC-11
  ];
  const child = `
    import { isSunday, compOffBalance } from ${JSON.stringify(REPORT_URL)};
    const dim = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
    const days = [];
    for (let y = 2024; y <= 2028; y++) for (let m = 1; m <= 12; m++) for (let d = 1; d <= dim(y, m); d++)
      days.push([y, m, d, y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0')]);
    const dfc = (y, m, d) => { y -= m <= 2 ? 1 : 0; const era = Math.floor(y / 400); const yoe = y - era * 400;
      const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
      return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468; };
    let bad = 0, sundays2026 = 0;
    const recs = [];
    for (const [y, m, d, s] of days) {
      const ref = (((dfc(y, m, d) + 4) % 7) + 7) % 7 === 0;
      if (isSunday(s) !== ref) bad++;
      if (y === 2026) recs.push({ att_date: s, status: 'P' });
      if (y === 2026 && ref) sundays2026++;
    }
    const codes = [{ code: 'P', present_value: 1, is_comp_off: false }];
    console.log(JSON.stringify({ offset: new Date(2026, 11, 13).getTimezoneOffset(), bad, sundays2026, earned: compOffBalance(recs, codes).earned }));
  `;
  for (const [tz, offset] of ZONES) {
    test(`isSunday and compOffBalance are correct with TZ=${tz}`, (t) => {
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', child], {
        env: { ...process.env, TZ: tz },
        encoding: 'utf8',
      });
      const r = JSON.parse(out);
      if (r.offset !== offset) return t.skip(`TZ=${tz} not honored on this platform (offset ${r.offset})`);
      assert.equal(r.bad, 0, 'isSunday disagrees with the reference');
      assert.equal(r.sundays2026, 52);
      assert.equal(r.earned, 52, 'every Sunday P in 2026 must earn exactly one comp-off day');
    });
  }
});

describe('summarizeMonth', () => {
  test('counts rows per status and omits statuses with no rows', () => {
    const records = [rec('2026-12-01', 'P'), rec('2026-12-02', 'P'), rec('2026-12-03', 'P'), rec('2026-12-04', 'A')];
    const r = summarizeMonth(records, CODES);
    assert.deepEqual(r.counts, { P: 3, A: 1 });
    assert.equal(r.marked, 4);
  });

  test('empty records give zeros and an empty counts object', () => {
    assert.deepEqual(summarizeMonth([], CODES), { counts: {}, present: 0, marked: 0 });
  });

  test('present = sum of present_value: P WFH OD PERM = 1, HL = 0.5, A CL SL LOP CO HOL = 0', () => {
    const r = summarizeMonth(CODES.map((c, i) => rec(`2026-12-${String(i + 1).padStart(2, '0')}`, c.code)), CODES);
    assert.equal(r.present, 4.5); // P + WFH + OD + PERM + HL
    assert.equal(r.marked, 11);
    for (const c of CODES) assert.equal(r.counts[c.code], 1, c.code);
  });

  test('HL counts as half a day', () => {
    assert.equal(summarizeMonth([rec('2026-12-01', 'HL')], CODES).present, 0.5);
    const three = ['01', '02', '03'].map((d) => rec(`2026-12-${d}`, 'HL'));
    assert.equal(summarizeMonth(three, CODES).present, 1.5);
  });

  test('present_value that arrives as a string (Postgres numeric) is coerced with Number()', () => {
    const codes = [
      { code: 'P', present_value: '1.0', is_comp_off: false },
      { code: 'HL', present_value: '0.5', is_comp_off: false },
    ];
    const r = summarizeMonth([rec('2026-12-01', 'P'), rec('2026-12-02', 'HL'), rec('2026-12-03', 'HL')], codes);
    assert.equal(r.present, 2);
    assert.equal(typeof r.present, 'number');
  });

  test('an unknown status contributes 0 to present but is still marked', () => {
    const r = summarizeMonth([rec('2026-12-01', 'P'), rec('2026-12-02', 'ZZZ')], CODES);
    assert.equal(r.present, 1);
    assert.equal(r.marked, 2);
  });

  test('uses the code table it is given (an edited present_value changes the total)', () => {
    const codes = CODES.map((c) => (c.code === 'PERM' ? { ...c, present_value: 0.5 } : c));
    assert.equal(summarizeMonth([rec('2026-12-01', 'PERM')], codes).present, 0.5);
  });

  test('does not mutate its inputs and ignores record order', () => {
    const records = Object.freeze([rec('2026-12-02', 'A'), rec('2026-12-01', 'P')].map((r) => Object.freeze(r)));
    const codes = Object.freeze(CODES.map((c) => Object.freeze(c)));
    const a = summarizeMonth(records, codes);
    const b = summarizeMonth([...records].reverse(), codes);
    assert.deepEqual(a, b);
  });

  test('marked is the number of records, even when two records share a date', () => {
    const r = summarizeMonth([rec('2026-12-01', 'P'), rec('2026-12-01', 'A'), rec('2026-12-02', 'P')], CODES);
    assert.equal(r.marked, 3);
    assert.deepEqual(r.counts, { P: 2, A: 1 });
  });

  test('result has exactly counts, present, marked', () => {
    assert.deepEqual(Object.keys(summarizeMonth([], CODES)).sort(), ['counts', 'marked', 'present']);
  });
});

describe('isOffDay', () => {
  const H = new Set(['2026-12-25', '2026-12-13']);
  test('a Sunday is off with no holidays given, and a weekday is not', () => {
    assert.equal(isOffDay('2026-12-13'), true);
    assert.equal(isOffDay('2026-12-14'), false);
    assert.equal(isOffDay('2026-12-14', new Set()), false);
  });
  test('a holiday on a weekday is off; a day next to it is not', () => {
    assert.equal(isOffDay('2026-12-25', H), true); // a Friday
    assert.equal(isOffDay('2026-12-24', H), false);
    assert.equal(isOffDay('2026-12-26', H), false);
  });
  test('a holiday that falls on a Sunday is simply off, once', () => {
    assert.equal(isOffDay('2026-12-13', H), true);
  });
});

describe('compOffBalance', () => {
  const HOLS = new Set(['2026-12-15', '2026-12-13']); // a Tuesday, and a Sunday
  test('a holiday worked as P or OD earns one day each, like a Sunday', () => {
    assert.deepEqual(compOffBalance([rec('2026-12-15', 'P'), rec('2026-12-15', 'OD')], CODES, HOLS), { earned: 2, used: 0, balance: 2 });
  });
  test('a holiday marked HOL or A earns nothing; the same weekday without a holiday earns nothing', () => {
    assert.deepEqual(compOffBalance([rec('2026-12-15', 'HOL'), rec('2026-12-15', 'A')], CODES, HOLS), { earned: 0, used: 0, balance: 0 });
    assert.deepEqual(compOffBalance([rec('2026-12-15', 'P')], CODES), { earned: 0, used: 0, balance: 0 });
    assert.deepEqual(compOffBalance([rec('2026-12-15', 'P')], CODES, new Set(['2026-12-16'])), { earned: 0, used: 0, balance: 0 });
  });
  test('a holiday on a Sunday earns one day, not two, and a CO taken is still subtracted', () => {
    assert.deepEqual(compOffBalance([rec('2026-12-13', 'P'), rec('2026-12-14', 'CO')], CODES, HOLS), { earned: 1, used: 1, balance: 0 });
  });
  test('the holidays argument is optional: Sundays still earn without it', () => {
    assert.deepEqual(compOffBalance([rec(SUN[0], 'P')], CODES), { earned: 1, used: 0, balance: 1 });
  });

  test('a Sunday worked as P or OD earns one day each', () => {
    const r = compOffBalance([rec(SUN[0], 'P'), rec(SUN[1], 'OD')], CODES);
    assert.deepEqual(r, { earned: 2, used: 0, balance: 2 });
  });

  test('Sunday HOL (company leave) and Sunday A earn nothing', () => {
    const r = compOffBalance([rec(SUN[0], 'HOL'), rec(SUN[1], 'A')], CODES);
    assert.deepEqual(r, { earned: 0, used: 0, balance: 0 });
  });

  test('a weekday worked earns nothing', () => {
    assert.deepEqual(compOffBalance([rec(MON, 'P'), rec('2026-12-15', 'OD')], CODES), { earned: 0, used: 0, balance: 0 });
  });

  test('any code with present_value > 0 earns on a Sunday (WFH and HL included, per contract rule)', () => {
    const r = compOffBalance([rec(SUN[0], 'WFH'), rec(SUN[1], 'HL'), rec(SUN[2], 'PERM')], CODES);
    assert.equal(r.earned, 3);
  });

  test('CO rows are used, on any day of the week', () => {
    const r = compOffBalance([rec(SUN[0], 'P'), rec(SUN[1], 'P'), rec(MON, 'CO')], CODES);
    assert.deepEqual(r, { earned: 2, used: 1, balance: 1 });
  });

  test('CO on a Sunday is used but does not earn', () => {
    assert.deepEqual(compOffBalance([rec(SUN[0], 'CO')], CODES), { earned: 0, used: 1, balance: -1 });
  });

  test('balance may go negative', () => {
    const r = compOffBalance([rec(SUN[0], 'P'), rec('2026-12-14', 'CO'), rec('2026-12-15', 'CO'), rec('2026-12-16', 'CO')], CODES);
    assert.deepEqual(r, { earned: 1, used: 3, balance: -2 });
  });

  test('used follows the is_comp_off flag, not the code name', () => {
    const codes = [
      ...CODES.filter((c) => c.code !== 'CO'),
      { code: 'CO', present_value: 0, is_comp_off: false },
      { code: 'OFF', present_value: 0, is_comp_off: true },
    ];
    // CO (flag false) must not count; both OFF rows (flag true) must.
    const r = compOffBalance([rec(MON, 'CO'), rec('2026-12-15', 'OFF'), rec('2026-12-16', 'OFF')], codes);
    assert.equal(r.used, 2);
  });

  test('present_value as a string is coerced before the > 0 test', () => {
    const codes = [
      { code: 'P', present_value: '1.0', is_comp_off: false },
      { code: 'HOL', present_value: '0.0', is_comp_off: false },
    ];
    assert.equal(compOffBalance([rec(SUN[0], 'P'), rec(SUN[1], 'HOL')], codes).earned, 1);
  });

  test('an unknown status neither earns nor uses', () => {
    assert.deepEqual(compOffBalance([rec(SUN[0], 'ZZZ'), rec(MON, 'ZZZ')], CODES), { earned: 0, used: 0, balance: 0 });
  });

  test('empty input is all zeros and the result has exactly earned, used, balance', () => {
    const r = compOffBalance([], CODES);
    assert.deepEqual(r, { earned: 0, used: 0, balance: 0 });
    assert.deepEqual(Object.keys(r).sort(), ['balance', 'earned', 'used']);
  });

  test('does not mutate its inputs', () => {
    const records = Object.freeze([Object.freeze(rec(SUN[0], 'P'))]);
    const codes = Object.freeze(CODES.map((c) => Object.freeze(c)));
    assert.equal(compOffBalance(records, codes).balance, 1);
  });
});

describe('toCsv', () => {
  const cols = ['a', 'b'];

  test('first line is the column list, rows follow in column order', () => {
    assert.equal(toCsv([{ b: 2, a: 1 }], cols), 'a,b\r\n1,2');
  });

  test('lines are joined with CRLF and there is no trailing newline', () => {
    const csv = toCsv([{ a: 1, b: 2 }, { a: 3, b: 4 }], cols);
    assert.equal(csv, 'a,b\r\n1,2\r\n3,4');
    assert.ok(!csv.endsWith('\n') && !csv.endsWith('\r'));
    assert.equal(csv.split('\n').length, 3);
    assert.ok(!/(^|[^\r])\n/.test(csv), 'every line break is CRLF');
  });

  test('no rows gives just the header, with no trailing newline', () => {
    assert.equal(toCsv([], cols), 'a,b');
  });

  test('null, undefined and missing keys are empty cells; 0 and false are not', () => {
    assert.equal(toCsv([{ a: null, b: undefined }, { a: 1 }, { a: 0, b: false }], cols), 'a,b\r\n,\r\n1,\r\n0,false');
  });

  test('extra keys on a row are ignored', () => {
    assert.equal(toCsv([{ a: 1, b: 2, c: 3 }], cols), 'a,b\r\n1,2');
  });

  test('numbers and booleans are written with String()', () => {
    assert.equal(toCsv([{ a: 1.5, b: true }], cols), 'a,b\r\n1.5,true');
  });

  test('a cell with a comma is wrapped in quotes', () => {
    assert.equal(toCsv([{ a: 'Smith, John', b: 'x' }], cols), 'a,b\r\n"Smith, John",x');
  });

  test('a cell with a double quote is wrapped and the quote is doubled', () => {
    assert.equal(toCsv([{ a: 'say "hi"', b: 'x' }], cols), 'a,b\r\n"say ""hi""",x');
  });

  test('a cell with LF or CR is wrapped, line break kept inside the quotes', () => {
    assert.equal(toCsv([{ a: 'l1\nl2', b: 'x' }], cols), 'a,b\r\n"l1\nl2",x');
    assert.equal(toCsv([{ a: 'l1\r\nl2', b: 'x' }], cols), 'a,b\r\n"l1\r\nl2",x');
  });

  test('plain text, accents and an empty string are not quoted', () => {
    assert.equal(toCsv([{ a: 'Zoë Ñandú', b: '' }], cols), 'a,b\r\nZoë Ñandú,');
  });

  describe('formula-injection guard', () => {
    for (const lead of ['=', '+', '-', '@']) {
      test(`a cell starting with ${lead} gets a leading apostrophe`, () => {
        assert.equal(toCsv([{ a: `${lead}1+1`, b: 'x' }], cols), `a,b\r\n'${lead}1+1,x`);
      });
    }

    test('a cell starting with a tab gets a leading apostrophe', () => {
      assert.equal(toCsv([{ a: '\tcmd', b: 'x' }], cols), "a,b\r\n'\tcmd,x");
    });

    test('a cell starting with CR gets the apostrophe and is then quoted because it contains CR', () => {
      assert.equal(toCsv([{ a: '\rcmd', b: 'x' }], cols), `a,b\r\n"'\rcmd",x`);
    });

    test('guard and quoting combine: =HYPERLINK("u","x")', () => {
      assert.equal(toCsv([{ a: '=HYPERLINK("u","x")', b: 'x' }], cols), `a,b\r\n"'=HYPERLINK(""u"",""x"")",x`);
    });

    test('a negative number is also guarded (the rule applies to String(v))', () => {
      assert.equal(toCsv([{ a: -2, b: 0 }], cols), "a,b\r\n'-2,0");
    });

    test('a leading symbol later in the text, dates and emails are left alone', () => {
      assert.equal(toCsv([{ a: 'a=b', b: '2026-12-13' }, { a: 'x@y.com', b: 'k-1' }], cols), 'a,b\r\na=b,2026-12-13\r\nx@y.com,k-1');
    });

    test('a cell that already starts with an apostrophe is not touched', () => {
      assert.equal(toCsv([{ a: "'=1", b: 'x' }], cols), "a,b\r\n'=1,x");
    });
  });

  test('does not add a BOM (the download code adds it)', () => {
    assert.ok(!toCsv([{ a: 1, b: 2 }], cols).startsWith('﻿'));
  });

  test('round trip: an RFC 4180 parser reads back every nasty cell (guard prefix aside)', () => {
    const parse = (text) => {
      const rows = [];
      let row = [], cell = '', q = false;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (q) {
          if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
          else if (c === '"') q = false;
          else cell += c;
        } else if (c === '"') q = true;
        else if (c === ',') { row.push(cell); cell = ''; }
        else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
        else cell += c;
      }
      row.push(cell); rows.push(row);
      return rows;
    };
    // Deterministic pseudo-random strings over the characters that matter.
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const alphabet = ['a', 'Z', '1', ' ', ',', '"', '\r', '\n', '=', '+', '-', '@', '\t', "'", 'é'];
    const cells = [];
    for (let i = 0; i < 400; i++) {
      let s = '';
      for (let n = Math.floor(rnd() * 7); n > 0; n--) s += alphabet[Math.floor(rnd() * alphabet.length)];
      cells.push(s);
    }
    const guarded = (s) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
    const rows = [];
    for (let i = 0; i < cells.length; i += 2) rows.push({ a: cells[i], b: cells[i + 1] });
    const parsed = parse(toCsv(rows, cols));
    assert.deepEqual(parsed[0], cols);
    assert.equal(parsed.length, rows.length + 1);
    rows.forEach((r, i) => assert.deepEqual(parsed[i + 1], [guarded(r.a), guarded(r.b)], JSON.stringify(r)));
  });
});

describe('Reports screen and export keep the Hours worked and Late days columns', () => {
  const src = readFileSync(new URL('../js/reports.js', import.meta.url), 'utf8');

  test('the on-screen table has both headers and both cells', () => {
    assert.match(src, /th\('Hours worked', 'num'\), th\('Late days', 'num'\)/);
    assert.match(src, /String\(w\.hours\)/);
    assert.match(src, /String\(w\.late\)/);
  });

  test('the export passes each person\'s check-ins to buildGrid, which adds both columns', () => {
    assert.match(src, /checkins: data\.checks\.get\(p\.id\)/);
    const g = buildGrid({ ym: '2026-11', codes: [], people: [{ id: 'x', full_name: 'X', records: [], checkins: [] }] });
    assert.deepEqual(g.head.map((h) => h.v).slice(-2), ['Hours worked', 'Late days']);
  });
});
