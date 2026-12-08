// SPDX-License-Identifier: AGPL-3.0-only
//
// The website onboarding form's own rules (#2732), on top of the brand voice show rules: the
// link-or-fallback rule, what the client is shown, its progress and its readiness. Ported from the
// voice app at 0cef403 (src/questionnaire.ts: validLink, hostAllowed, fallbackShown,
// linkSatisfied, websiteAnswered, websiteProgress and submissionReadiness's required branch), so
// a client is counted the same here as there. Pure; no rule deletes an answer.

import type { WebsiteDefinition, WebsiteQuestion } from './website-definition.ts';
import { answerOf, questionShows, type VoiceAnswer, type VoiceAnswers } from './rules.ts';

// https://, a host, an optional port, then nothing or a path, query or fragment of printable
// ASCII. No user part, no spaces, no other scheme.
const LINK = /^https:\/\/([A-Za-z0-9.-]+)(?::[0-9]+)?(?:[/?#][!-~]*)?$/u;
// Only ASCII space, tab and line breaks are trimmed; a no-break space leaves the link invalid.
const EDGE_SPACE = /^[ \t\n\r]+|[ \t\n\r]+$/gu;

/** An entry starting with "." matches that domain and any subdomain; any other its exact host. */
export function websiteHostAllowed(host: string, hosts: readonly string[]): boolean {
  const name = host.toLowerCase();
  if (name === '' || name.startsWith('.') || name.includes('..')) return false;
  return hosts.some((entry) => {
    const allowed = entry.toLowerCase();
    return allowed.startsWith('.')
      ? name === allowed.slice(1) || name.endsWith(allowed)
      : name === allowed;
  });
}

/** Whether a value is a link on one of these hosts, as the voice app's guard reads it. */
export function websiteLinkValid(value: unknown, hosts: readonly string[]): boolean {
  if (typeof value !== 'string') return false;
  const host = LINK.exec(value.replaceAll(EDGE_SPACE, ''))?.[1];
  return host !== undefined && websiteHostAllowed(host, hosts);
}

/** A website question is answered only by its main answer; a note or follow-up alone is not. */
export function websiteAnswered(answer: VoiceAnswer | undefined): boolean {
  if (answer === undefined) return false;
  const parts = Array.isArray(answer.main) ? answer.main : [answer.main];
  return parts.some((part) => typeof part === 'string' && part.trim().length > 0);
}

function question(definition: WebsiteDefinition, code: string): WebsiteQuestion | undefined {
  return definition.questions.find((item) => item.code === code);
}

function bySource(definition: WebsiteDefinition, sourceId: string): WebsiteQuestion | undefined {
  return definition.questions.find((item) => item.sourceId === sourceId);
}

function fallbackOf(definition: WebsiteDefinition, link: WebsiteQuestion) {
  return definition.questions.find((item) => item.fallbackFor === link.sourceId);
}

const linkHolds = (link: WebsiteQuestion, answers: VoiceAnswers): boolean =>
  websiteLinkValid(answerOf(answers, link.code)?.main, link.linkHosts);

/**
 * Whether the form shows a question: its show rule holds, and a fallback question shows only while
 * its link question shows and holds no valid link.
 */
export function websiteQuestionShows(
  definition: WebsiteDefinition,
  answers: VoiceAnswers,
  code: string,
): boolean {
  const asked = question(definition, code);
  if (asked === undefined || !questionShows(definition, answers, code)) return false;
  if (asked.fallbackFor === null) return true;
  const link = bySource(definition, asked.fallbackFor);
  return (
    link !== undefined && questionShows(definition, answers, link.code) && !linkHolds(link, answers)
  );
}

/** A link question is met by a valid link, or by an answer to its fallback question. */
export function websiteLinkSatisfied(
  definition: WebsiteDefinition,
  answers: VoiceAnswers,
  code: string,
): boolean {
  const link = question(definition, code);
  if (link === undefined) return false;
  const fallback = fallbackOf(definition, link);
  return (
    linkHolds(link, answers) ||
    (fallback !== undefined && websiteAnswered(answerOf(answers, fallback.code)))
  );
}

/** A link question once satisfied; any other once its main answer has content. */
function done(definition: WebsiteDefinition, answers: VoiceAnswers, asked: WebsiteQuestion) {
  return asked.linkHosts.length > 0
    ? websiteLinkSatisfied(definition, answers, asked.code)
    : websiteAnswered(answerOf(answers, asked.code));
}

// What the client is shown, less the fallbacks, which stand in for their link and never count
// on their own.
const counted = (definition: WebsiteDefinition, answers: VoiceAnswers, asked: WebsiteQuestion) =>
  asked.fallbackFor === null && questionShows(definition, answers, asked.code);

export interface WebsiteProgress {
  readonly sections: readonly {
    readonly section: string;
    readonly answered: number;
    readonly total: number;
  }[];
  readonly answered: number;
  readonly total: number;
}

/**
 * Answered of shown, per section and overall, as the voice app's websiteProgress counts it. A
 * section with nothing to show reads 0 of 0.
 */
export function websiteProgress(
  definition: WebsiteDefinition,
  answers: VoiceAnswers,
): WebsiteProgress {
  const sections = definition.sections.map((section) => {
    const shown = section.questionCodes
      .map((code) => question(definition, code))
      .filter((asked) => asked !== undefined && counted(definition, answers, asked))
      .map((asked) => asked as WebsiteQuestion);
    return {
      section: section.title,
      answered: shown.filter((asked) => done(definition, answers, asked)).length,
      total: shown.length,
    };
  });
  return {
    sections,
    answered: sections.reduce((sum, section) => sum + section.answered, 0),
    total: sections.reduce((sum, section) => sum + section.total, 0),
  };
}

export interface WebsiteReadiness {
  readonly answered: number;
  readonly total: number;
  readonly required: number;
  readonly remaining: number;
  readonly ready: boolean;
  /** The codes of shown required link questions not yet met. */
  readonly missingLinks: readonly string[];
}

/** Ready when every shown required question is met: a link by a valid link or its fallback. */
export function websiteReadiness(
  definition: WebsiteDefinition,
  answers: VoiceAnswers,
): WebsiteReadiness {
  const due = definition.questions.filter(
    (asked) => asked.required && counted(definition, answers, asked),
  );
  const met = due.filter((asked) => done(definition, answers, asked));
  return {
    answered: met.length,
    total: due.length,
    required: due.length,
    remaining: due.length - met.length,
    ready: due.length > 0 && met.length === due.length,
    missingLinks: due
      .filter((asked) => asked.linkHosts.length > 0 && !met.includes(asked))
      .map((asked) => asked.code),
  };
}
