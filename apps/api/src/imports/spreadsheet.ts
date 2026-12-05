import { strFromU8, unzipSync } from 'fflate';

/**
 * Reads the first sheet of a CSV or XLSX file into rows of cell text. No formulas are evaluated:
 * XLSX cells give their cached value. Numbers stay as written in the file (XLSX stores plain
 * decimals); date columns are converted by the importer, which knows which columns hold dates.
 */
export class SpreadsheetError extends Error {}

/** Cap on the uncompressed size of the XLSX parts we read, against zip bombs. */
const MAX_UNZIPPED = 40 * 1024 * 1024;

export function readSheet(body: Buffer, type: 'csv' | 'xlsx'): string[][] {
  return type === 'csv' ? parseCsv(decodeText(body)) : parseXlsx(body);
}

function decodeText(body: Buffer): string {
  let text = new TextDecoder('utf-8', { fatal: false }).decode(body);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

/** RFC 4180: commas, double quotes with "" escapes, CRLF or LF line ends. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
    } else {
      cell += ch;
    }
    i += 1;
  }
  if (quoted) throw new SpreadsheetError('A quoted value is not closed.');
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (m, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

/** Text of every <t> element inside a fragment (rich text runs are joined). */
function textOf(fragment: string): string {
  let out = '';
  for (const m of fragment.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return unescapeXml(out);
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]!) : null;
}

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

export function parseXlsx(body: Buffer): string[][] {
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(body), {
      filter: (f) => {
        const wanted =
          f.name === 'xl/workbook.xml' ||
          f.name === 'xl/_rels/workbook.xml.rels' ||
          f.name === 'xl/sharedStrings.xml' ||
          /^xl\/worksheets\/[^/]+\.xml$/.test(f.name);
        if (!wanted) return false;
        total += f.originalSize;
        if (total > MAX_UNZIPPED) throw new SpreadsheetError('The spreadsheet is too large once unpacked.');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof SpreadsheetError) throw e;
    throw new SpreadsheetError('The file is not a valid XLSX workbook.');
  }
  const workbook = files['xl/workbook.xml'];
  if (!workbook) throw new SpreadsheetError('The file is not a valid XLSX workbook.');
  // The first sheet in workbook order, followed through its relationship to its part.
  const firstSheet = /<sheet\b[^>]*>/.exec(strFromU8(workbook));
  const relId = firstSheet ? attr(firstSheet[0], 'r:id') : null;
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const rels = files['xl/_rels/workbook.xml.rels'];
  if (relId && rels) {
    for (const m of strFromU8(rels).matchAll(/<Relationship\b[^>]*>/g)) {
      if (attr(m[0], 'Id') === relId) {
        const target = attr(m[0], 'Target') ?? '';
        sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      }
    }
  }
  const sheet = files[sheetPath];
  if (!sheet) throw new SpreadsheetError('The workbook has no worksheet.');

  const shared: string[] = [];
  const ss = files['xl/sharedStrings.xml'];
  if (ss) for (const m of strFromU8(ss).matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1]!));

  const rows: string[][] = [];
  for (const rm of strFromU8(sheet).matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const rowAttrs = rm[1] ?? rm[3] ?? '';
    const r = Number(attr(` ${rowAttrs}`, 'r') ?? rows.length + 1);
    const cells: string[] = [];
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = ` ${cm[1]}`;
      const inner = cm[2] ?? '';
      const ref = attr(tag, 'r');
      const t = attr(tag, 't');
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value = '';
      if (t === 's') value = shared[Number(v)] ?? '';
      else if (t === 'inlineStr') value = textOf(inner);
      else if (t === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else if (v !== undefined) value = unescapeXml(v);
      const col = ref ? columnIndex(ref) : cells.length;
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    while (rows.length < r - 1) rows.push([]);
    rows[r - 1] = cells;
  }
  return rows;
}

/** An Excel serial day number (1900 date system) as YYYY-MM-DD, or null if it is not one. */
export function excelSerialDate(text: string): string | null {
  if (!/^\d{4,6}(\.\d+)?$/.test(text)) return null;
  const days = Math.floor(Number(text));
  const ms = Date.UTC(1899, 11, 30) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}
