// SPDX-License-Identifier: AGPL-3.0-only
//
// The Scaling Roadmap score from the brand voice questionnaire's section five equals the voice
// app's for the same answers. `roadmap-score-cases.json` was made by running the voice app's own
// score code (voice-generator 0cef403, src/Roadmap.tsx: roadmapScore, tierFor, the overall and
// category advice, and the weakest stage, lifted as written) over made-up answers on its roadmap
// bank, each answer then keyed by the v5 question of the same source id. Nothing in the cases
// was worked out by hand or by this repository's code.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VOICE_V5, type VoiceAnswers } from '../../packages/core-records/src/voice/index.ts';
import {
  ROADMAP_SECTION,
  roadmapAdvice,
  roadmapQuestions,
  roadmapScore,
  roadmapTier,
  weakestStage,
} from '../../packages/core-records/src/voice/roadmap-score.ts';

interface Part {
  readonly yes: number;
  readonly total: number;
  readonly percent: number;
}
interface Case {
  readonly name: string;
  readonly answers: VoiceAnswers;
  readonly expected: {
    readonly overall: number;
    readonly answered: number;
    readonly total: number;
    readonly stages: Readonly<Record<string, Part>>;
    readonly categories: Readonly<Record<string, Part>>;
    readonly tier: string;
    readonly weakest: string;
    readonly summary: string | null;
    readonly advice: Readonly<Record<string, string | null>>;
  };
}
const fixture = JSON.parse(
  readFileSync(join(import.meta.dirname, 'roadmap-score-cases.json'), 'utf8'),
) as { readonly source: { readonly commit: string }; readonly cases: readonly Case[] };

describe('section five of v5 is the 24 roadmap questions, three to a stage', () => {
  it('every question of the section scores under one of the eight stages', () => {
    const questions = roadmapQuestions(VOICE_V5);
    expect(questions).toHaveLength(24);
    expect(new Set(questions.map((question) => question.section))).toEqual(
      new Set([ROADMAP_SECTION]),
    );
    expect(
      VOICE_V5.questions.filter((question) => question.section === ROADMAP_SECTION),
    ).toHaveLength(24);
    const perStage = new Map<string, number>();
    for (const question of questions) {
      perStage.set(question.stage, (perStage.get(question.stage) ?? 0) + 1);
    }
    expect([...perStage.values()]).toEqual([3, 3, 3, 3, 3, 3, 3, 3]);
  });
});

describe("the score equals the voice app's for the same made-up answers", () => {
  it('the cases came from the voice app at 0cef403 and cover every tier', () => {
    expect(fixture.source.commit).toBe('0cef403e2d448a08a369d94f7f50aa1dd387d3fb');
    expect(new Set(fixture.cases.map((each) => each.expected.tier))).toEqual(
      new Set(['low', 'medium', 'high']),
    );
  });

  for (const each of fixture.cases) {
    it(each.name, () => {
      const score = roadmapScore(VOICE_V5, each.answers);
      const { expected } = each;
      expect({
        overall: score.overall,
        answered: score.answered,
        total: score.total,
        stages: score.stages,
        categories: score.categories,
      }).toEqual({
        overall: expected.overall,
        answered: expected.answered,
        total: expected.total,
        stages: expected.stages,
        categories: expected.categories,
      });
      expect(score.remaining).toBe(expected.total - expected.answered);
      expect(roadmapTier(score.overall).key).toBe(expected.tier);
      expect(weakestStage(score).key).toBe(expected.weakest);
      expect(roadmapAdvice('overall', score.overall)?.heading ?? null).toBe(expected.summary);
      for (const [category, heading] of Object.entries(expected.advice)) {
        const percent = score.categories[category]?.percent ?? -1;
        expect(roadmapAdvice(category, percent)?.heading ?? null).toBe(heading);
      }
    });
  }

  it('answers outside section five never move the score or the count', () => {
    const outside = Object.fromEntries(
      VOICE_V5.questions
        .filter((question) => question.section !== ROADMAP_SECTION)
        .map((question) => [question.code, { main: 'Yes', followup: '', note: 'x' }]),
    );
    const score = roadmapScore(VOICE_V5, outside);
    expect([score.overall, score.answered, score.remaining]).toEqual([0, 0, 24]);
  });
});
