// SPDX-License-Identifier: AGPL-3.0-only
//
// The website onboarding questionnaire as content (#2732, spec #2712): the voice app's second
// client form, `website-2026-11-30-v1` (voice-generator content/website-onboarding-v1.json at
// 0cef403), copied beside the brand voice bank byte for byte but for one example (a fictional
// phone and address written in shapes the client-material gate accepts; the digest test names it). It loads through the brand voice
// loader, so the same shape and cross-reference checks hold and the same show rules read it, and
// gains what only this form has: required questions, link questions with their host list,
// fallback questions that stand in for a link, the section list with minutes, and the prefill map
// (which brand voice, account and earlier website answers are offered into which question).
// Files are links, never uploads. `tests/records/website-onboarding-digest.test.ts` proves the
// copy. No database, network or clock.

import bank from './website-onboarding-v1.json' with { type: 'json' };
import {
  VOICE_V5,
  loadVoiceDefinition,
  type VoiceDefinition,
  type VoiceQuestion,
  type VoiceSection,
} from './definition.ts';

/** The voice app commit the website bank and its link cases were copied from. */
export const WEBSITE_V1_SOURCE_COMMIT = '0cef403e2d448a08a369d94f7f50aa1dd387d3fb';

export interface WebsiteQuestion extends VoiceQuestion {
  /** Must be met, when shown, before the form can be submitted. */
  readonly required: boolean;
  /** Where the answer feeds the build, as the voice app's handoff reads it. */
  readonly feeds: readonly string[];
  /** A link question's hosts: an entry starting with "." matches that domain and its subdomains. */
  readonly linkHosts: readonly string[];
  readonly linkTitle: string;
  /** The source_id of the link question this one stands in for, or null. */
  readonly fallbackFor: string | null;
  /** The repeatable-fields columns that hold a sentence. */
  readonly longFields: readonly string[];
}

export interface WebsiteSection extends VoiceSection {
  readonly id: string;
  readonly intro: string;
  readonly minutes: number;
}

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

export interface WebsiteDefinition extends VoiceDefinition {
  /** The brand voice version its prefill reads. */
  readonly voiceVersion: string;
  readonly questions: readonly WebsiteQuestion[];
  readonly sections: readonly WebsiteSection[];
  readonly prefill: readonly WebsitePrefill[];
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

type Raw = Readonly<Record<string, unknown>>;

function fail(where: string, message: string): never {
  throw new Error(`website definition: ${where}: ${message}`);
}

function record(value: unknown, where: string): Raw {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    fail(where, 'is not an object');
  return value as Raw;
}

function text(raw: Raw, key: string, where: string, fallback?: string): string {
  const value = raw[key] ?? fallback;
  if (typeof value !== 'string') fail(where, `${key} is not text`);
  return value;
}

function texts(raw: Raw, key: string, where: string): readonly string[] {
  const value = raw[key] ?? [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    fail(where, `${key} is not a list of text`);
  return value as readonly string[];
}

function optionalText(raw: Raw, key: string, where: string): string | null {
  return raw[key] === undefined ? null : text(raw, key, where);
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) freeze(inner);
  }
  return value;
}

const rowFieldsOf = (question: VoiceQuestion): readonly string[] =>
  question.control.kind === 'repeatable-fields' ? question.control.fields : [];

function readMarks(raw: Raw, question: VoiceQuestion): WebsiteQuestion {
  const where = question.code;
  if (typeof raw['required'] !== 'boolean') fail(where, 'required is not true or false');
  const linkHosts = texts(raw, 'link_hosts', where);
  if (raw['link_hosts'] !== undefined && linkHosts.length === 0) fail(where, 'link_hosts is empty');
  const longFields = texts(raw, 'long_fields', where);
  const fields = rowFieldsOf(question);
  for (const field of longFields)
    if (!fields.includes(field)) fail(where, `long field ${field} is not a row field`);
  return {
    ...question,
    required: raw['required'],
    feeds: texts(raw, 'feeds', where),
    linkHosts,
    linkTitle: text(raw, 'link_title', where, ''),
    fallbackFor: optionalText(raw, 'fallback_for', where),
    longFields,
  };
}

function checkFallbacks(questions: readonly WebsiteQuestion[]): void {
  const bySource = new Map(questions.map((question) => [question.sourceId, question]));
  const taken = new Set<string>();
  for (const question of questions) {
    if (question.fallbackFor === null) continue;
    const link = bySource.get(question.fallbackFor);
    if (link === undefined || link.linkHosts.length === 0)
      fail(question.code, `fallback_for ${question.fallbackFor} is not a link question`);
    if (taken.has(link.sourceId)) fail(question.code, `${link.sourceId} has two fallbacks`);
    taken.add(link.sourceId);
  }
}

function readSections(rawBank: Raw, derived: readonly VoiceSection[]): readonly WebsiteSection[] {
  const listed = rawBank['sections'];
  if (!Array.isArray(listed)) fail('bank', 'sections is not a list');
  if (listed.length !== derived.length) fail('bank', 'sections are out of step with the questions');
  return derived.map((section, index) => {
    const raw = record(listed[index], `section ${index}`);
    if (text(raw, 'title', section.title) !== section.title)
      fail('bank', 'sections are out of step with the questions');
    const minutes = raw['minutes'];
    if (!Number.isInteger(minutes) || (minutes as number) < 0)
      fail(section.title, 'minutes is not a whole number');
    return {
      ...section,
      id: text(raw, 'id', section.title),
      intro: text(raw, 'intro', section.title, ''),
      minutes: minutes as number,
    };
  });
}

function readStringMap(raw: Raw, key: string, where: string): Record<string, string> | null {
  if (raw[key] === undefined) return null;
  const map = record(raw[key], `${where} ${key}`);
  if (!Object.values(map).every((value) => typeof value === 'string'))
    fail(where, `${key} holds a non-text value`);
  return map as Record<string, string>;
}

// An entry's sources in order of preference, each one a question or account field that exists.
function readSources(
  raw: Raw,
  where: string,
  known: (instrument: unknown, sourceId: string) => boolean,
): WebsitePrefill['from'] {
  const sources = raw['from'];
  if (!Array.isArray(sources) || sources.length === 0) fail(where, 'from names no source');
  return sources.map((item) => {
    const source = record(item, where);
    const instrument = source['instrument'];
    const sourceId = text(source, 'source_id', where);
    if (!known(instrument, sourceId))
      fail(where, `source ${String(instrument)} ${sourceId} is unknown`);
    return {
      instrument: instrument as PrefillInstrument,
      sourceId,
      part: optionalText(source, 'part', where),
    };
  });
}

function readPrefill(
  rawBank: Raw,
  questions: readonly WebsiteQuestion[],
  voice: VoiceDefinition,
): readonly WebsitePrefill[] {
  const listed = rawBank['prefill'] ?? [];
  if (!Array.isArray(listed)) fail('bank', 'prefill is not a list');
  const website = new Map(questions.map((question) => [question.sourceId, question]));
  const voiceSources = new Set(voice.questions.map((question) => question.sourceId));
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
    const from = readSources(raw, where, (instrument, sourceId) =>
      instrument === 'voice'
        ? voiceSources.has(sourceId)
        : instrument === 'website'
          ? website.has(sourceId)
          : instrument === 'account' && ACCOUNT_SOURCES.has(sourceId),
    );
    return {
      to: to.sourceId,
      toPart,
      mode,
      transform,
      from,
      map: readStringMap(raw, 'map', where),
      column,
    };
  });
}

/**
 * Reads a website bank into a checked, frozen definition on the brand voice loader, prefilled
 * from `voice`. Throws, naming the question or prefill entry, on content whose marks are wrong.
 */
export function loadWebsiteDefinition(
  content: unknown,
  voice: VoiceDefinition = VOICE_V5,
): WebsiteDefinition {
  const rawBank = record(content, 'bank');
  const version = text(rawBank, 'version', 'bank');
  const voiceVersion = text(rawBank, 'voice_version', 'bank');
  if (voiceVersion !== voice.version) fail('bank', `voice_version is not ${voice.version}`);
  const base = loadVoiceDefinition({ bank: content, display: { version, overrides: {} } });
  const rawQuestions = rawBank['questions'] as readonly unknown[];
  const questions = base.questions.map((question, index) =>
    readMarks(record(rawQuestions[index], question.code), question),
  );
  checkFallbacks(questions);
  return freeze({
    version,
    voiceVersion,
    questions,
    sections: readSections(rawBank, base.sections),
    prefill: readPrefill(rawBank, questions, voice),
  });
}

/** The website onboarding questionnaire, as every client answers it. */
export const WEBSITE_V1: WebsiteDefinition = loadWebsiteDefinition(bank);
