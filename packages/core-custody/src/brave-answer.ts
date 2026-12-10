// SPDX-License-Identifier: AGPL-3.0-only
// Brave answers are read whole in custody. No provider field outside this dialect crosses IPC.
import { keptOf, type Fields, type Outbound } from './egress-answer.ts';

export const BRAVE_WEB_PATH: string =
  '/res/v1/web/search?q={q}&count=10&text_decorations=false&extra_snippets=false';
export const BRAVE_CONTEXT_PATH: string =
  '/res/v1/llm/context?q={q}&maximum_number_of_tokens={tokens}&maximum_number_of_urls=10&enable_local=false';
export const BRAVE_MAX_BYTES = 262_144;
export interface WebResult {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly text: string;
}
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const keys = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean =>
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !value.includes('\0');
const url = (value: unknown): value is string => {
  if (!text(value, 2048)) return false;
  const parsed = URL.parse(value);
  return (
    parsed !== null &&
    ['https:', 'http:'].includes(parsed.protocol) &&
    parsed.username === '' &&
    parsed.password === ''
  );
};

function web(parsed: unknown): WebResult[] | undefined {
  if (!object(parsed) || !keys(parsed, ['web'])) return undefined;
  const block = parsed['web'];
  if (!object(block) || !keys(block, ['results'])) return undefined;
  const results = block['results'];
  if (!Array.isArray(results) || results.length > 10) return undefined;
  const kept: WebResult[] = [];
  for (const row of results) {
    if (
      !object(row) ||
      !keys(row, ['title', 'url', 'description']) ||
      !url(row['url']) ||
      !text(row['title'], 512) ||
      !text(row['description'], 8192)
    )
      return undefined;
    kept.push({
      number: kept.length + 1,
      title: row['title'],
      url: row['url'],
      text: row['description'],
    });
  }
  return kept;
}
function context(parsed: unknown): WebResult[] | undefined {
  if (!object(parsed) || !keys(parsed, ['grounding', 'sources'])) return undefined;
  const grounding = parsed['grounding'];
  const sources = parsed['sources'];
  if (
    !object(grounding) ||
    !keys(grounding, ['generic', 'map']) ||
    !Array.isArray(grounding['map']) ||
    grounding['map'].length > 0 ||
    !object(sources)
  )
    return undefined;
  const rows = grounding['generic'];
  if (!Array.isArray(rows) || rows.length > 10 || Object.keys(sources).length > 10)
    return undefined;
  const kept: WebResult[] = [];
  for (const row of rows) {
    if (
      !object(row) ||
      !keys(row, ['title', 'url', 'snippets']) ||
      !url(row['url']) ||
      !text(row['title'], 512) ||
      !Array.isArray(row['snippets']) ||
      row['snippets'].length > 32 ||
      !row['snippets'].every((part) => text(part, 32768))
    )
      return undefined;
    kept.push({
      number: kept.length + 1,
      title: row['title'],
      url: row['url'],
      text: (row['snippets'] as string[]).join('\n'),
    });
  }
  if (!metadata(sources, kept)) return undefined;
  return kept;
}
function metadata(sources: Record<string, unknown>, kept: readonly WebResult[]): boolean {
  return Object.entries(sources).every(
    ([address, entry]) =>
      kept.some((row) => row.url === address) &&
      object(entry) &&
      keys(entry, ['title', 'hostname'], ['age', 'snippet']) &&
      text(entry['title'], 512) &&
      text(entry['hostname'], 253) &&
      (entry['snippet'] === undefined || text(entry['snippet'], 32768)) &&
      (entry['age'] === undefined ||
        (Array.isArray(entry['age']) &&
          entry['age'].length <= 4 &&
          entry['age'].every((part) => text(part, 128)))),
  );
}
export function braveAnswer(
  outcome: Extract<Outbound, { ok: true }>,
  path: string,
): { readonly body: string; readonly values: readonly string[] } | undefined {
  if (
    outcome.mediaType !== 'application/json' ||
    outcome.notUtf8 ||
    Buffer.byteLength(outcome.body) > BRAVE_MAX_BYTES
  )
    return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(outcome.body);
  } catch {
    return undefined;
  }
  const results = path.startsWith('/res/v1/web/search?') ? web(parsed) : context(parsed);
  if (results === undefined) return undefined;
  // One UTF-8 byte per token is a conservative upper bound, independent of provider estimates.
  const budget = Number(new URLSearchParams(path.split('?')[1]).get('maximum_number_of_tokens'));
  if (
    path.startsWith('/res/v1/llm/context?') &&
    (!Number.isSafeInteger(budget) ||
      budget < 1024 ||
      budget > 32768 ||
      Buffer.byteLength(JSON.stringify(results)) > budget)
  )
    return undefined;
  // Inspect even discarded metadata, so it cannot carry a secret across a later schema change.
  return {
    body: JSON.stringify(results),
    values: [...results.flatMap((row) => [row.title, row.url, row.text]), outcome.body],
  };
}

export function keptRouteAnswer(
  outcome: Extract<Outbound, { ok: true }>,
  fields: Fields,
  destination: string,
  path: string,
): { readonly body: string; readonly values: readonly string[] } | undefined {
  return destination === 'brave' ? braveAnswer(outcome, path) : keptOf(outcome, fields);
}
