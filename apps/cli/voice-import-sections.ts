// SPDX-License-Identifier: AGPL-3.0-only
//
// One call of the voice app export's import sent and read (`voice-import.ts` sends each space
// through it), and a space's other sections: its standalone Scaling Roadmap answers, website form and
// consent receipts (docs/local/API.md, "The space's other sections"). They go in a second
// `questionnaire.import` for the same client, after its brand voice answers, carrying only the
// sections' own fields: only when those answers were copied, copied earlier, given in Ops Astro
// already, or the space has none. Otherwise they wait, named, so a roadmap answer never makes
// the brand voice record a refused copy still has to make. A dry run writes no brand voice
// answers, so after a space's answers would copy its sections call names the questions they
// fill (`brandVoiceCodes`), and the dry run counts what the apply does. Every rule is the
// server's; this file only sends, reads and counts, and prints no answer or receipt text.

import { randomUUID } from 'node:crypto';
import type { CliAnswer, Run } from './client.ts';

export interface SkippedSpace {
  /** The space's client id and code as the file gives them, when they have their shape. */
  readonly clientId: string | null;
  readonly spaceCode: string | null;
  readonly code: string;
  /** The fields the server's refusal names; none when it did not refuse. */
  readonly names: readonly string[];
  readonly why: readonly string[];
}

export type Named = Pick<SkippedSpace, 'clientId' | 'spaceCode'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SPACE_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const shaped = (value: unknown, pattern: RegExp): string | null =>
  typeof value === 'string' && pattern.test(value) ? value : null;

/** The space's client id and code as the file gives them, when they have their shape. */
export const namedOf = (body: Readonly<Record<string, unknown>>): Named => ({
  clientId: shaped(body['clientId'], UUID),
  spaceCode: shaped(body['spaceCode'], SPACE_CODE),
});

/** The space's own fields named, those it holds, and nothing else of it. */
export const fieldsOf = (
  body: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): Record<string, unknown> =>
  Object.fromEntries(fields.filter((field) => field in body).map((f) => [f, body[f]]));

export const count = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) ? value : 0;

const listed = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.map(String) : [];

/** One call sent once under a fresh operation: its applied detail, or why it was skipped. */
export async function sendOnce(
  run: Run,
  payload: Readonly<Record<string, unknown>>,
  named: Named,
): Promise<
  | { readonly detail: Readonly<Record<string, unknown>> }
  | { readonly skipped: SkippedSpace; readonly exit: number }
> {
  let answer: CliAnswer;
  try {
    answer = await run('questionnaire.import', { ...payload, operationId: randomUUID() });
  } catch {
    return {
      skipped: { ...named, code: 'NO_ANSWER', names: [], why: ['The server did not answer.'] },
      exit: 3,
    };
  }
  const said = (answer.body ?? {}) as Record<string, unknown>;
  if (answer.status >= 200 && answer.status < 300) {
    return { detail: (said['detail'] ?? {}) as Record<string, unknown> };
  }
  const refused = said['refused'] === true && typeof said['code'] === 'string';
  return {
    skipped: {
      ...named,
      code: refused ? String(said['code']) : `HTTP_${answer.status}`,
      names: refused ? listed(said['names']) : [],
      why: refused
        ? listed(said['fixes'])
        : ['The server failed this space; send the file again to retry it.'],
    },
    exit: refused ? 1 : 4,
  };
}

/** True when the space carries a website form, roadmap or consent receipts. */
export const hasSections = (body: Readonly<Record<string, unknown>>): boolean =>
  body['website'] !== undefined || body['roadmap'] !== undefined || body['consents'] !== undefined;

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;

/** The codes of the space's brand voice answers that hold any text: main, follow-up or note. */
export function filledCodes(body: Readonly<Record<string, unknown>>): readonly string[] {
  const { answers } = body;
  if (typeof answers !== 'object' || answers === null) return [];
  return Object.entries(answers as Readonly<Record<string, unknown>>)
    .filter(([, answer]) => {
      if (typeof answer !== 'object' || answer === null) return false;
      const { main, followup, note } = answer as Readonly<Record<string, unknown>>;
      return (
        (Array.isArray(main) ? main.some((one) => filled(one)) : filled(main)) ||
        filled(followup) ||
        filled(note)
      );
    })
    .map(([code]) => code);
}

/** True when the space carries brand voice answers or unmapped answers to copy. */
export function hasBrandVoice(body: Readonly<Record<string, unknown>>): boolean {
  const { answers, unmapped } = body;
  if (answers === undefined && unmapped === undefined) return false;
  const someAnswers =
    typeof answers !== 'object' || answers === null || Object.keys(answers).length > 0;
  return someAnswers || (Array.isArray(unmapped) && unmapped.length > 0);
}

/** Counts and a fixed reason for this client's website section. */
export interface CopiedWebsite {
  readonly answers: number;
  readonly submission: boolean;
  readonly reason: 'copied' | 'already_copied' | 'already_answered';
}

/** One client's sections, containing no copied answer text. */
export interface CopiedSections {
  readonly clientId: string;
  readonly spaceCode: string;
  readonly roadmap: { readonly copied: number; readonly kept: number };
  readonly consents: { readonly copied: number; readonly already: number };
  readonly website?: CopiedWebsite;
}

export interface SectionsReceipt {
  readonly copied: readonly CopiedSections[];
  readonly skipped: readonly SkippedSpace[];
  readonly totals: {
    readonly spaces: number;
    readonly roadmapCopied: number;
    readonly roadmapKept: number;
    readonly consentsCopied: number;
    readonly consentsAlready: number;
    readonly websiteAnswers?: number;
    readonly websiteSubmissions?: number;
    readonly skipped: number;
  };
}

/** The sections of every space sent so far. */
export class SectionsTally {
  readonly #copied: CopiedSections[] = [];
  readonly #skipped: SkippedSpace[] = [];
  #spaces = 0;
  #websites = 0;

  count(website = false): void {
    this.#spaces += 1;
    if (website) this.#websites += 1;
  }

  copied(one: CopiedSections): void {
    this.#copied.push(one);
  }

  skipped(one: SkippedSpace): void {
    this.#skipped.push(one);
  }

  receipt(): SectionsReceipt {
    const add = (pick: (each: CopiedSections) => number): number =>
      this.#copied.reduce((total, each) => total + pick(each), 0);
    return {
      copied: [...this.#copied],
      skipped: [...this.#skipped],
      totals: {
        spaces: this.#spaces,
        roadmapCopied: add((each) => each.roadmap.copied),
        roadmapKept: add((each) => each.roadmap.kept),
        consentsCopied: add((each) => each.consents.copied),
        consentsAlready: add((each) => each.consents.already),
        ...(this.#websites === 0
          ? {}
          : {
              websiteAnswers: add((each) => each.website?.answers ?? 0),
              websiteSubmissions: add((each) => (each.website?.submission === true ? 1 : 0)),
            }),
        skipped: this.#skipped.length,
      },
    };
  }
}

/** The fields of a space's sections call, as the format names them. */
const SECTION_FIELDS = ['clientId', 'spaceCode', 'roadmap', 'consents', 'website'] as const;

const pair = <A extends string, B extends string>(
  value: unknown,
  [a, b]: readonly [A, B],
): Record<A | B, number> => {
  const held = (typeof value === 'object' && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  return { [a]: count(held[a]), [b]: count(held[b]) } as Record<A | B, number>;
};

/** Read only the website counts and the server's fixed reason. */
function websiteCounts(value: unknown): CopiedWebsite | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { answers, submission, reason } = value as Record<string, unknown>;
  if (reason !== 'copied' && reason !== 'already_copied' && reason !== 'already_answered')
    return undefined;
  return { answers: count(answers), submission: submission === true, reason };
}

/**
 * What a space's brand voice answers did for its sections: copied (or, on a dry run, would
 * copy) in this run, let them go (copied earlier, answered here, or none), or stop them.
 */
export type BrandVoiceOutcome = 'copied' | 'go' | 'stop';

/**
 * A space's sections sent once, when it has any and its brand voice answers let them go; the
 * exit they earn. A space whose brand voice answers were refused has its sections named as
 * waiting, which earns nothing more: the refusal already did.
 */
export async function sendSections(
  run: Run,
  body: Readonly<Record<string, unknown>>,
  apply: boolean,
  brandVoice: BrandVoiceOutcome,
  tally: SectionsTally,
): Promise<number> {
  if (!hasSections(body)) return 0;
  tally.count(body['website'] !== undefined);
  const named = namedOf(body);
  if (brandVoice === 'stop') {
    tally.skipped({
      ...named,
      code: 'BRAND_VOICE_NOT_COPIED',
      names: [],
      why: [
        'This space’s brand voice answers were not copied, so its other sections were not sent.',
        'Fix what the brand voice refusal names, then send the file again.',
      ],
    });
    return 0;
  }
  const first = !apply && brandVoice === 'copied' ? { brandVoiceCodes: filledCodes(body) } : {};
  const sent = await sendOnce(run, { ...fieldsOf(body, SECTION_FIELDS), ...first, apply }, named);
  if (!('detail' in sent)) {
    tally.skipped(sent.skipped);
    return sent.exit;
  }
  const { detail } = sent;
  const website = websiteCounts(detail['website']);
  tally.copied({
    clientId: String(detail['clientId']),
    spaceCode: String(detail['spaceCode']),
    roadmap: pair(detail['roadmap'], ['copied', 'kept']),
    consents: pair(detail['consents'], ['copied', 'already']),
    ...(website === undefined ? {} : { website }),
  });
  return 0;
}
