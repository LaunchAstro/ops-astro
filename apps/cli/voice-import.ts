// SPDX-License-Identifier: AGPL-3.0-only
//
// `pnpm cli questionnaire.import --file <export> [--apply]`: the voice app's answers copied onto
// Ops Astro clients (docs/local/API.md, "The voice app's export"). The file is opened read only
// and never written; each space goes to the server as one `questionnaire.import`, under its own
// operation id and in its own transaction, so a refused space leaves the rest to copy. Only the
// format's own fields of a space are sent; any other field of the file stays behind. Without
// `--apply` every space is a dry run, which the server checks and writes no client data for. The
// receipt adds up the server's answers: what was copied, what had no question in Ops Astro,
// what an earlier run had already copied, and what was skipped and why. A space an earlier run
// copied is not skipped: a file sent again after an answer was lost on the way back lists it as
// copied earlier, and it leaves the exit as it was. Every rule is the server's; this file only
// reads and counts.
//
// No answer, question or note from the file is ever printed: the receipt carries ids, codes
// and counts, and a file that cannot be read or parsed is named by its fault alone (a JSON
// parse error quotes the text it stopped at).

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CliAnswer } from './client.ts';

export const VOICE_EXPORT_FORMAT = 'ops-astro-voice-export-1';

export type Run = (verb: string, payload: Readonly<Record<string, unknown>>) => Promise<CliAnswer>;

/** A file the import cannot read, by its fault only. */
export class VoiceExportUnreadable extends Error {}

export interface CopiedSpace {
  readonly clientId: string;
  readonly spaceCode: string;
  readonly answers: number;
  readonly unmapped: number;
  readonly submission: boolean;
  readonly referenceCount: number;
}

export interface SkippedSpace {
  /** The space's client id and code as the file gives them, when they have their shape. */
  readonly clientId: string | null;
  readonly spaceCode: string | null;
  readonly code: string;
  readonly why: readonly string[];
}

/** A space whose client an earlier run already copied: nothing is copied twice. */
export interface CopiedEarlierSpace {
  readonly clientId: string | null;
  readonly spaceCode: string | null;
}

export interface VoiceImportReceipt {
  /** False for a dry run: `copied` then lists what an apply would copy, and nothing is written. */
  readonly applied: boolean;
  readonly copied: readonly CopiedSpace[];
  readonly skipped: readonly SkippedSpace[];
  readonly copiedEarlier: readonly CopiedEarlierSpace[];
  readonly totals: {
    readonly spaces: number;
    readonly copied: number;
    readonly answers: number;
    readonly unmapped: number;
    readonly submissions: number;
    readonly skipped: number;
    readonly copiedEarlier: number;
  };
}

/** The fields of one space, as the format names them: no other field of the file is sent. */
const SPACE_FIELDS = [
  'clientId',
  'spaceCode',
  'version',
  'answers',
  'unmapped',
  'submittedAt',
  'referenceCount',
] as const;

/** The space's own fields, those it holds, and nothing else of it. */
const fieldsOf = (body: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(SPACE_FIELDS.filter((field) => field in body).map((f) => [f, body[f]]));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SPACE_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const shaped = (value: unknown, pattern: RegExp): string | null =>
  typeof value === 'string' && pattern.test(value) ? value : null;

/** The export's spaces, or the file's fault in words that quote none of it. */
export function readVoiceExport(path: string): readonly unknown[] {
  let text: string;
  try {
    text = readFileSync(path, { encoding: 'utf8', flag: 'r' });
  } catch {
    throw new VoiceExportUnreadable(`cannot read the export file ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new VoiceExportUnreadable('the export file is not valid JSON');
  }
  const body = parsed as { readonly format?: unknown; readonly spaces?: unknown } | null;
  if (typeof body !== 'object' || body === null || body.format !== VOICE_EXPORT_FORMAT) {
    throw new VoiceExportUnreadable(`the export file is not ${VOICE_EXPORT_FORMAT}`);
  }
  if (!Array.isArray(body.spaces)) throw new VoiceExportUnreadable('the export has no spaces list');
  return body.spaces as readonly unknown[];
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) ? value : 0;

/** The server's refusal for a client an earlier copy already brought across. */
const COPIED_EARLIER = 'VOICE_ALREADY_COPIED';

type Sent =
  | { readonly copied: CopiedSpace }
  | { readonly copiedEarlier: CopiedEarlierSpace }
  | { readonly skipped: SkippedSpace; readonly exit: number };

/** One space sent once: what it copied, that an earlier run had, or why it was skipped. */
async function sendSpace(run: Run, one: unknown, apply: boolean): Promise<Sent> {
  const body = (typeof one === 'object' && one !== null ? one : {}) as Record<string, unknown>;
  const named = {
    clientId: shaped(body['clientId'], UUID),
    spaceCode: shaped(body['spaceCode'], SPACE_CODE),
  };
  let answer: CliAnswer;
  try {
    answer = await run('questionnaire.import', {
      ...fieldsOf(body),
      operationId: randomUUID(),
      apply,
    });
  } catch {
    return {
      skipped: { ...named, code: 'NO_ANSWER', why: ['The server did not answer.'] },
      exit: 3,
    };
  }
  const said = (answer.body ?? {}) as Record<string, unknown>;
  if (answer.status >= 200 && answer.status < 300) {
    const detail = (said['detail'] ?? {}) as Record<string, unknown>;
    return {
      copied: {
        clientId: String(detail['clientId']),
        spaceCode: String(detail['spaceCode']),
        answers: count(detail['answers']),
        unmapped: count(detail['unmapped']),
        submission: detail['submission'] === true,
        referenceCount: count(detail['referenceCount']),
      },
    };
  }
  const refused = said['refused'] === true && typeof said['code'] === 'string';
  if (refused && said['code'] === COPIED_EARLIER) return { copiedEarlier: named };
  const fixes = Array.isArray(said['fixes']) ? said['fixes'].map(String) : [];
  return {
    skipped: {
      ...named,
      code: refused ? String(said['code']) : `HTTP_${answer.status}`,
      why: refused ? fixes : ['The server failed this space; send the file again to retry it.'],
    },
    exit: refused ? 1 : 4,
  };
}

/** Every space of the file sent once, in file order; the receipt, and 0 only when none was skipped. */
export async function importVoiceExport(
  run: Run,
  path: string,
  apply: boolean,
): Promise<{ readonly exit: number; readonly receipt: VoiceImportReceipt }> {
  const spaces = readVoiceExport(path);
  const copied: CopiedSpace[] = [];
  const skipped: SkippedSpace[] = [];
  const copiedEarlier: CopiedEarlierSpace[] = [];
  let worst = 0;
  for (const one of spaces) {
    // oxlint-disable-next-line no-await-in-loop -- one space, one transaction, in file order
    const sent = await sendSpace(run, one, apply);
    if ('copied' in sent) copied.push(sent.copied);
    else if ('copiedEarlier' in sent) copiedEarlier.push(sent.copiedEarlier);
    else {
      skipped.push(sent.skipped);
      worst = Math.max(worst, sent.exit);
    }
  }
  const sum = (pick: (space: CopiedSpace) => number): number =>
    copied.reduce((total, space) => total + pick(space), 0);
  const totals = {
    spaces: spaces.length,
    copied: copied.length,
    answers: sum((space) => space.answers),
    unmapped: sum((space) => space.unmapped),
    submissions: sum((space) => (space.submission ? 1 : 0)),
    skipped: skipped.length,
    copiedEarlier: copiedEarlier.length,
  };
  return { exit: worst, receipt: { applied: apply, copied, skipped, copiedEarlier, totals } };
}
