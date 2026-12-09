// SPDX-License-Identifier: AGPL-3.0-only
//
// The Scaling Roadmap score, from the brand voice questionnaire's section five. The voice app
// asked the same 24 Yes / No / Not sure questions as a form of its own and scored them in
// src/Roadmap.tsx; this is that score, worked the same way, so a client's number here is the
// number the voice app would give for the same answers:
//
// - Yes scores 1; No, Not sure and no answer score 0. Only the exact answer "Yes" counts.
// - Each of the eight stages has three questions; its percent is its Yes count over its
//   questions. Each category is two stages, its percent their Yes count over their questions.
// - The overall score is every Yes over every section-five question, out of 100.
// - Percents round to the nearest whole number, a half rounding up (Math.round).
// - A question is answered when its main answer, follow-up or note holds text, as the rest of
//   the questionnaire counts it; a note alone answers a question but scores nothing.
//
// The words (stages, categories, tiers and advice) are the voice app's
// content/roadmap-content.json, copied byte for byte beside this file
// (`tests/records/roadmap-content-digest.test.ts` proves the copy). Which stage a question scores
// under is the bank's own `substage` mark, read by source id, so a later release that keeps a
// question keeps its stage. Pure: the screens and the client record read the same score.

import bank from './questionnaire-v5.json' with { type: 'json' };
import content from './roadmap-content.json' with { type: 'json' };
import type { VoiceDefinition, VoiceQuestion } from './definition.ts';
import { answerOf, hasVoiceAnswer, type VoiceAnswers } from './rules.ts';

/** The voice app commit the roadmap words and the score's working were taken from. */
export const ROADMAP_SOURCE_COMMIT = '0cef403e2d448a08a369d94f7f50aa1dd387d3fb';

/** The questionnaire section that holds the roadmap's questions. */
export const ROADMAP_SECTION = 'Scaling Roadmap';

export interface RoadmapTier {
  readonly key: string;
  readonly name: string;
  readonly from: number;
  readonly to: number;
}
export interface RoadmapStage {
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly tagline: string;
  readonly headline: string;
  readonly outcome: string;
  readonly why: readonly { readonly text: string; readonly source: string }[];
}
export interface RoadmapCategory {
  readonly key: string;
  readonly title: string;
  readonly blurb: string;
  readonly stages: readonly string[];
}
export interface RoadmapAdvice {
  readonly category: string;
  readonly tier: string;
  readonly heading: string;
  readonly body: string;
}
export interface RoadmapContent {
  readonly title: string;
  readonly heading: string;
  readonly intro: string;
  readonly honesty: string;
  readonly tiers: readonly RoadmapTier[];
  readonly stages: readonly RoadmapStage[];
  readonly categories: readonly RoadmapCategory[];
  readonly recommendations: readonly RoadmapAdvice[];
}

export const ROADMAP_CONTENT: RoadmapContent = content;

export interface RoadmapPart {
  readonly yes: number;
  readonly total: number;
  readonly percent: number;
}

export interface RoadmapScore {
  readonly overall: number;
  readonly answered: number;
  readonly total: number;
  /** Questions still to answer before the results show. */
  readonly remaining: number;
  readonly stages: Readonly<Record<string, RoadmapPart>>;
  readonly categories: Readonly<Record<string, RoadmapPart>>;
}

export type RoadmapQuestion = VoiceQuestion & { readonly stage: string };

const STAGE_OF_SOURCE: ReadonlyMap<string, string> = new Map(
  bank.questions.flatMap((question) =>
    'substage' in question && typeof question.substage === 'string'
      ? [[question.source_id, question.substage] as const]
      : [],
  ),
);

const percent = (yes: number, total: number): number =>
  total === 0 ? 0 : Math.round((100 * yes) / total);

/** The definition's section-five questions, each with the stage it scores under. */
export function roadmapQuestions(definition: VoiceDefinition): readonly RoadmapQuestion[] {
  return definition.questions.flatMap((question) => {
    const stage = STAGE_OF_SOURCE.get(question.sourceId);
    return question.section === ROADMAP_SECTION && stage !== undefined
      ? [{ ...question, stage }]
      : [];
  });
}

/** The roadmap score for a set of answers on a definition. */
export function roadmapScore(definition: VoiceDefinition, answers: VoiceAnswers): RoadmapScore {
  const questions = roadmapQuestions(definition);
  const said = (question: RoadmapQuestion): boolean =>
    answerOf(answers, question.code)?.main === 'Yes';
  const stages: Record<string, RoadmapPart> = {};
  for (const stage of ROADMAP_CONTENT.stages) {
    const group = questions.filter((question) => question.stage === stage.key);
    const yes = group.filter((question) => said(question)).length;
    stages[stage.key] = { yes, total: group.length, percent: percent(yes, group.length) };
  }
  const categories: Record<string, RoadmapPart> = {};
  for (const category of ROADMAP_CONTENT.categories) {
    const parts = category.stages.map((key) => stages[key] ?? { yes: 0, total: 0, percent: 0 });
    const yes = parts.reduce((sum, part) => sum + part.yes, 0);
    const total = parts.reduce((sum, part) => sum + part.total, 0);
    categories[category.key] = { yes, total, percent: percent(yes, total) };
  }
  const yes = questions.filter((question) => said(question)).length;
  const answered = questions.filter((question) =>
    hasVoiceAnswer(answerOf(answers, question.code)),
  ).length;
  return {
    overall: percent(yes, questions.length),
    answered,
    total: questions.length,
    remaining: questions.length - answered,
    stages,
    categories,
  };
}

/** The tier a score out of 100 sits in; outside every tier, the lowest. */
export function roadmapTier(value: number): RoadmapTier {
  const tiers = ROADMAP_CONTENT.tiers;
  return tiers.find((tier) => value >= tier.from && value <= tier.to) ?? (tiers[0] as RoadmapTier);
}

/** The advice for a category ("overall" for the whole score) at a score's tier, if any. */
export function roadmapAdvice(category: string, value: number): RoadmapAdvice | undefined {
  const tier = roadmapTier(value).key;
  return ROADMAP_CONTENT.recommendations.find(
    (item) => item.category === category && item.tier === tier,
  );
}

/** The stage to start with: the lowest percent, the earliest in the loop on a tie. */
export function weakestStage(score: RoadmapScore): RoadmapStage {
  const at = (stage: RoadmapStage): number => score.stages[stage.key]?.percent ?? 0;
  return ROADMAP_CONTENT.stages.reduce((low, stage) => (at(stage) < at(low) ? stage : low));
}
