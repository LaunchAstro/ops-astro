// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, statSync } from 'node:fs';

export class ClientCsvUnreadable extends Error {}

export interface CsvRow {
  readonly line: number;
  readonly row: Readonly<Record<string, string>>;
  readonly error?: string;
}

const COLUMNS = new Set([
  'name',
  'lifecycle',
  'industry',
  'website',
  'type',
  'package',
  'monthly_value',
  'services',
  'tags',
  'main_contact_name',
  'main_contact_email',
  'main_contact_phone',
  'main_contact_role',
  'abn',
  'legal_name',
  'address',
  'source',
  'external_key',
]);

interface Cells {
  readonly line: number;
  readonly values: readonly string[];
}

/** RFC 4180 cells, retaining the physical start line even across quoted newlines. */
function cellsOf(text: string): readonly Cells[] {
  const rows: Cells[] = [];
  let values: string[] = [];
  let value = '';
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start';
  let line = 1;
  let start = 1;
  const cell = () => {
    values.push(value);
    value = '';
    state = 'start';
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (state === 'quoted') {
      if (char === '"') {
        if (text[at + 1] === '"') {
          value += '"';
          at += 1;
        } else state = 'closed';
      } else {
        value += char;
        if (char === '\n' || (char === '\r' && text[at + 1] !== '\n')) line += 1;
      }
    } else if (char === ',') cell();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[at + 1] === '\n') at += 1;
      cell();
      if (values.length !== 1 || values[0] !== '') rows.push({ line: start, values });
      values = [];
      line += 1;
      start = line;
    } else if (char === '"' && state === 'start') state = 'quoted';
    else {
      if (state === 'closed' || char === '"') {
        throw new ClientCsvUnreadable(`invalid CSV quoting at line ${String(line)}`);
      }
      value += char;
      state = 'plain';
    }
  }
  if (state === 'quoted')
    throw new ClientCsvUnreadable(`unclosed CSV quote at line ${String(start)}`);
  if (values.length > 0 || value !== '' || state === 'closed') {
    cell();
    rows.push({ line: start, values });
  }
  return rows;
}

/** No input text is included in an error or a receipt. */
export function readClientCsv(path: string): readonly CsvRow[] {
  let text: string;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > 10 * 1024 * 1024) throw new Error('size');
    const bytes = readFileSync(path);
    if (bytes.length > 10 * 1024 * 1024) throw new Error('size');
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/u, '');
  } catch {
    throw new ClientCsvUnreadable('cannot read CSV: choose a regular UTF-8 file of at most 10 MB');
  }
  const [header, ...rows] = cellsOf(text);
  if (header === undefined)
    throw new ClientCsvUnreadable('the CSV needs a header with a name column');
  const keys = header.values.map((key) => key.trim().toLowerCase().replaceAll(' ', '_'));
  if (
    !keys.includes('name') ||
    keys.some((key) => !COLUMNS.has(key)) ||
    new Set(keys).size !== keys.length
  ) {
    throw new ClientCsvUnreadable('the CSV needs name and only recognised, unrepeated columns');
  }
  if (rows.length > 10_000)
    throw new ClientCsvUnreadable('keep the CSV to at most 10000 client rows');
  const seen = new Map<string, number>();
  return rows.map(({ line, values }) => {
    const row = Object.fromEntries(keys.map((key, at) => [key, values[at] ?? '']));
    if (values.length !== keys.length) {
      return { line, row, error: 'The row has a different number of cells from the header.' };
    }
    const identities = [
      ['name', row['name']?.trim().toLowerCase()],
      ['key', row['external_key']?.trim()],
    ].flatMap(([kind, value]) => (value === undefined || value === '' ? [] : [`${kind}:${value}`]));
    const prior = identities.map((id) => seen.get(id)).find((at) => at !== undefined);
    if (prior !== undefined) {
      return {
        line,
        row,
        error: `The client name or external key repeats line ${String(prior)}. Keep one row per client.`,
      };
    }
    for (const id of identities) seen.set(id, line);
    return { line, row };
  });
}
