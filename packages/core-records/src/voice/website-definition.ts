// SPDX-License-Identifier: AGPL-3.0-only
//
// The website onboarding questionnaire as content (#2732, spec #2712): the voice app's second
// client form, `website-2026-11-30-v1` (voice-generator content/website-onboarding-v1.json at
// 0cef403), copied beside the brand voice bank byte for byte but for the spans the repository's
// content gates refuse, which the digest test names. It loads through the brand voice loader, so
// the same shape and cross-reference checks hold and the same show rules read it, and
// gains what only this form has: required questions, link questions with their host list,
// fallback questions that stand in for a link, the section list with minutes, and the prefill map
// (which brand voice, account and earlier website answers are offered into which question).
// Files are links, never uploads. `tests/records/website-onboarding-digest.test.ts` proves the
// copy. Released through the registry as its form's current release, so a later version is cut
// as `docs/local/questionnaire-releases.md` says. No database, network or clock.

import bank from './website-onboarding-v1.json' with { type: 'json' };
import {
  VOICE_V5,
  loadVoiceDefinition,
  type VoiceDefinition,
  type VoiceQuestion,
  type VoiceSection,
} from './definition.ts';
import { registerQuestionnaireRelease } from './releases.ts';
import { readPrefill, type WebsitePrefill } from './website-prefill.ts';
import { fail, optionalText, record, rowFieldsOf, text, texts, type Raw } from './website-read.ts';

export type { PrefillInstrument, WebsitePrefill } from './website-prefill.ts';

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
  /** Each option's key, in option order, or its text where it has none (the voice app's optionKey). */
  readonly optionKeys: readonly string[];
}

export interface WebsiteSection extends VoiceSection {
  readonly id: string;
  readonly intro: string;
  readonly minutes: number;
}

export interface WebsiteDefinition extends VoiceDefinition {
  /** The brand voice version its prefill reads. */
  readonly voiceVersion: string;
  readonly questions: readonly WebsiteQuestion[];
  readonly sections: readonly WebsiteSection[];
  readonly prefill: readonly WebsitePrefill[];
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) freeze(inner);
  }
  return value;
}

function readMarks(raw: Raw, question: VoiceQuestion): WebsiteQuestion {
  const where = question.code;
  if (typeof raw['required'] !== 'boolean') fail(where, 'required is not true or false');
  const linkHosts = texts(raw, 'link_hosts', where);
  if (raw['link_hosts'] !== undefined && linkHosts.length === 0) fail(where, 'link_hosts is empty');
  const longFields = texts(raw, 'long_fields', where);
  const fields = rowFieldsOf(question);
  for (const field of longFields)
    if (!fields.includes(field)) fail(where, `long field ${field} is not a row field`);
  const rawOptions = (raw['options'] ?? []) as readonly unknown[];
  const optionKeys = question.options.map(
    (option, index) => text(record(rawOptions[index], where), 'key', where, '') || option.text,
  );
  return {
    ...question,
    required: raw['required'],
    feeds: texts(raw, 'feeds', where),
    linkHosts,
    linkTitle: text(raw, 'link_title', where, ''),
    fallbackFor: optionalText(raw, 'fallback_for', where),
    longFields,
    optionKeys,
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

/** The form the website onboarding questionnaire is in the release registry (`releases.ts`). */
export const WEBSITE_ONBOARDING_FORM = 'website-onboarding';

registerQuestionnaireRelease({
  form: WEBSITE_ONBOARDING_FORM,
  definition: WEBSITE_V1,
  current: true,
});
