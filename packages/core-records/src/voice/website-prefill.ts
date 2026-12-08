// SPDX-License-Identifier: AGPL-3.0-only
//
// The website onboarding form's prefill map (#2732): which brand voice, account and earlier website
// answers are offered into which question, read and checked against the form and brand voice v5
// as the voice app's src/prefill.ts reads it at 0cef403. The map only: turning it into offers is
// the answer commands' work (#2733).

import type { VoiceDefinition, VoiceQuestion } from './definition.ts';
import type { WebsiteQuestion } from './website-definition.ts';
import { fail, optionalText, record, rowFieldsOf, text, type Raw } from './website-read.ts';

export type PrefillInstrument = 'voice' | 'website' | 'account';

export interface WebsitePrefill {
  /** The website question offered into, by source_id; `toPart` names one of its row fields. */
  readonly to: string;
  readonly toPart: string | null;
  /** `copy` fills a question the client never saved; `show` offers it ("Use this"). */
  readonly mode: 'copy' | 'show';
  readonly transform: string;
  /** The sources in order of preference. */
  readonly from: readonly {
    readonly instrument: PrefillInstrument;
    readonly sourceId: string;
    readonly part: string | null;
  }[];
  readonly map: Readonly<Record<string, string>> | null;
  readonly column: string | null;
}

const TRANSFORMS: ReadonlySet<string> = new Set([
  'text',
  'abn-digits',
  'au-address',
  'ticks-to-rows',
  'domain',
  'field',
]);
const ACCOUNT_SOURCES: ReadonlySet<string> = new Set(['login-email']);

function readStringMap(raw: Raw, key: string, where: string): Record<string, string> | null {
  if (raw[key] === undefined) return null;
  const map = record(raw[key], `${where} ${key}`);
  if (!Object.values(map).every((value) => typeof value === 'string'))
    fail(where, `${key} holds a non-text value`);
  return map as Record<string, string>;
}

// What a source names: a question of its form, the account's email, or nothing.
type Source = VoiceQuestion | 'account' | undefined;
// The parts of an address the au-address split gives (the voice app's AuAddress).
const ADDRESS_PARTS: ReadonlySet<string> = new Set(['name', 'street', 'place']);

// A source's part, as the voice app's prefill reads it: a `field` entry reads one row field of a
// repeatable source; every other transform reads the main answer or the follow-up; the account's
// email has no part.
function checkPart(where: string, transform: string, source: Source, part: string | null): void {
  if (source === 'account') {
    if (part !== null) fail(where, 'the account email has no part');
  } else if (transform === 'field') {
    if (part === null || !rowFieldsOf(source as VoiceQuestion).includes(part))
      fail(where, `part ${String(part)} is not a row field of its source`);
  } else if (part !== null && part !== 'main' && part !== 'followup') {
    fail(where, `part ${part} is not main or followup`);
  }
}

// An entry's sources in order of preference, each one a question or account field that exists.
function readSources(
  raw: Raw,
  where: string,
  transform: string,
  lookup: (instrument: unknown, sourceId: string) => Source,
): readonly (WebsitePrefill['from'][number] & { readonly question: Source })[] {
  const sources = raw['from'];
  if (!Array.isArray(sources) || sources.length === 0) fail(where, 'from names no source');
  return sources.map((item) => {
    const source = record(item, where);
    const instrument = source['instrument'];
    const sourceId = text(source, 'source_id', where);
    const question = lookup(instrument, sourceId);
    if (question === undefined) fail(where, `source ${String(instrument)} ${sourceId} is unknown`);
    const part = optionalText(source, 'part', where);
    checkPart(where, transform, question, part);
    return { instrument: instrument as PrefillInstrument, sourceId, part, question };
  });
}

// A map only where its transform reads one: au-address maps the address parts onto the target's
// row fields; ticks-to-rows maps the source's ticked options onto the text of its column.
function checkMap(
  where: string,
  entry: { transform: string; to: WebsiteQuestion; column: string | null },
  map: Readonly<Record<string, string>> | null,
  sources: readonly { readonly question: Source }[],
): void {
  if (entry.transform === 'au-address') {
    for (const [part, field] of Object.entries(map ?? {}))
      if (!ADDRESS_PARTS.has(part) || !rowFieldsOf(entry.to).includes(field))
        fail(where, `map ${part} to ${field} names no address part or row field`);
  } else if (entry.transform === 'ticks-to-rows') {
    if (entry.column === null) fail(where, 'ticks-to-rows names no column');
    for (const { question } of sources) {
      // The voice app names a ticked option by its key, or its text where it has none; brand voice
      // v5 options carry no key.
      const offered =
        question === 'account' || question === undefined
          ? []
          : 'optionKeys' in question
            ? (question as WebsiteQuestion).optionKeys
            : question.options.map((option) => option.text);
      if (question === 'account' || question?.kind !== 'tick')
        fail(where, 'ticks-to-rows reads a question that is not a tick');
      for (const option of Object.keys(map ?? {}))
        if (!offered.includes(option)) fail(where, `map names ${option}, not an option`);
    }
  } else if (map !== null) {
    fail(where, `transform ${entry.transform} reads no map`);
  }
}

export function readPrefill(
  rawBank: Raw,
  questions: readonly WebsiteQuestion[],
  voice: VoiceDefinition,
): readonly WebsitePrefill[] {
  const listed = rawBank['prefill'] ?? [];
  if (!Array.isArray(listed)) fail('bank', 'prefill is not a list');
  const website = new Map(questions.map((question) => [question.sourceId, question]));
  const voiceBySource = new Map(voice.questions.map((question) => [question.sourceId, question]));
  const lookup = (instrument: unknown, sourceId: string): Source =>
    instrument === 'voice'
      ? voiceBySource.get(sourceId)
      : instrument === 'website'
        ? website.get(sourceId)
        : instrument === 'account' && ACCOUNT_SOURCES.has(sourceId)
          ? 'account'
          : undefined;
  return listed.map((entry, index): WebsitePrefill => {
    const raw = record(entry, `prefill ${index}`);
    const where = `prefill ${index}`;
    const to = website.get(text(raw, 'to', where));
    if (to === undefined) fail(where, `to ${String(raw['to'])} is not a website question`);
    const toPart = optionalText(raw, 'to_part', where);
    const column = optionalText(raw, 'column', where);
    for (const field of [toPart, column])
      if (field !== null && !rowFieldsOf(to).includes(field))
        fail(where, `${field} is not a row field of ${to.sourceId}`);
    const mode = raw['mode'];
    if (mode !== 'copy' && mode !== 'show') fail(where, 'mode is not copy or show');
    const transform = text(raw, 'transform', where);
    if (!TRANSFORMS.has(transform)) fail(where, `transform ${transform} is unknown`);
    const sources = readSources(raw, where, transform, lookup);
    const map = readStringMap(raw, 'map', where);
    checkMap(where, { transform, to, column }, map, sources);
    const from = sources.map(({ instrument, sourceId, part }) => ({ instrument, sourceId, part }));
    return { to: to.sourceId, toPart, mode, transform, from, map, column };
  });
}
