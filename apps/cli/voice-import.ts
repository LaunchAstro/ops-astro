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
// copied earlier, and it leaves the exit as it was. A space's other sections (its roadmap and
// consent receipts) follow its brand voice answers in a call of their own
// (`voice-import-sections.ts`). Every rule is the server's; this file only reads and counts.
//
// No answer, question or note from the file is ever printed: the receipt carries ids, codes
// and counts, and a file that cannot be read or parsed is named by its fault alone (a JSON
// parse error quotes the text it stopped at).

import { readFileSync } from 'node:fs';
import type { CliAnswer } from './client.ts';
import {
  SectionsTally,
  count,
  fieldsOf,
  hasBrandVoice,
  hasSections,
  namedOf,
  sendOnce,
  sendSections,
  type BrandVoiceOutcome,
  type SectionsReceipt,
} from './voice-import-sections.ts';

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
  /** The spaces' other sections, each client's sent after its brand voice answers. */
  readonly sections: SectionsReceipt;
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

/** The server's refusal for a client an earlier copy already brought across. */
const COPIED_EARLIER = 'VOICE_ALREADY_COPIED';

/** The server's refusal for a client that answered in Ops Astro: its sections still go. */
const ANSWERED_HERE = 'VOICE_ALREADY_ANSWERED';

type Sent =
  | { readonly copied: CopiedSpace }
  | { readonly copiedEarlier: CopiedEarlierSpace }
  | { readonly skipped: SkippedSpace; readonly exit: number };

/** One space's brand voice answers sent once: what they copied, that an earlier run had, or why they were skipped. */
async function sendSpace(
  run: Run,
  body: Readonly<Record<string, unknown>>,
  apply: boolean,
): Promise<Sent> {
  const named = namedOf(body);
  const sent = await sendOnce(run, { ...fieldsOf(body, SPACE_FIELDS), apply }, named);
  if (!('detail' in sent)) {
    return sent.skipped.code === COPIED_EARLIER ? { copiedEarlier: named } : sent;
  }
  const { detail } = sent;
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

interface BrandVoiceTally {
  readonly copied: CopiedSpace[];
  readonly skipped: SkippedSpace[];
  readonly copiedEarlier: CopiedEarlierSpace[];
}

/**
 * A space's brand voice answers sent and counted, unless it has none but its other sections:
 * whether its sections may follow, and the exit it earns.
 */
async function brandVoicePart(
  run: Run,
  body: Readonly<Record<string, unknown>>,
  apply: boolean,
  tally: BrandVoiceTally,
): Promise<{ readonly brandVoice: BrandVoiceOutcome; readonly exit: number }> {
  if (hasSections(body) && !hasBrandVoice(body)) return { brandVoice: 'go', exit: 0 };
  const sent = await sendSpace(run, body, apply);
  if ('copied' in sent) {
    tally.copied.push(sent.copied);
    return { brandVoice: 'copied', exit: 0 };
  }
  if ('copiedEarlier' in sent) {
    tally.copiedEarlier.push(sent.copiedEarlier);
    return { brandVoice: 'go', exit: 0 };
  }
  tally.skipped.push(sent.skipped);
  return { brandVoice: sent.skipped.code === ANSWERED_HERE ? 'go' : 'stop', exit: sent.exit };
}

/** The brand voice receipt's totals over every space of the file. */
function totalsOf(spaces: number, tally: BrandVoiceTally): VoiceImportReceipt['totals'] {
  const sum = (pick: (space: CopiedSpace) => number): number =>
    tally.copied.reduce((total, space) => total + pick(space), 0);
  return {
    spaces,
    copied: tally.copied.length,
    answers: sum((space) => space.answers),
    unmapped: sum((space) => space.unmapped),
    submissions: sum((space) => (space.submission ? 1 : 0)),
    skipped: tally.skipped.length,
    copiedEarlier: tally.copiedEarlier.length,
  };
}

/** Every space of the file sent once, in file order; the receipt, and 0 only when none was skipped. */
export async function importVoiceExport(
  run: Run,
  path: string,
  apply: boolean,
): Promise<{ readonly exit: number; readonly receipt: VoiceImportReceipt }> {
  const spaces = readVoiceExport(path);
  const tally: BrandVoiceTally = { copied: [], skipped: [], copiedEarlier: [] };
  const sections = new SectionsTally();
  let worst = 0;
  for (const one of spaces) {
    const body = (typeof one === 'object' && one !== null ? one : {}) as Record<string, unknown>;
    // oxlint-disable-next-line no-await-in-loop -- one space, one transaction, in file order
    const part = await brandVoicePart(run, body, apply, tally);
    // oxlint-disable-next-line no-await-in-loop -- then its sections, in their own transaction
    const sectionsExit = await sendSections(run, body, apply, part.brandVoice, sections);
    worst = Math.max(worst, part.exit, sectionsExit);
  }
  return {
    exit: worst,
    receipt: {
      applied: apply,
      ...tally,
      sections: sections.receipt(),
      totals: totalsOf(spaces.length, tally),
    },
  };
}
