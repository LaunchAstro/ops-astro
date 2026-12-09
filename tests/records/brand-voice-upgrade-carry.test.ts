// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one suite on one registry, its cases in order */
//
// The questionnaire release registry and the carry rules, with no database. Every released
// definition is kept and looked up by its version, one is current per form, and a release is
// refused when its mapping is wrong. Carrying a client's answers to a later release keeps each
// answer whose question is unchanged (same source id, prompt, kind and option labels), with
// option codes translated through the release's mapping, and leaves every changed, dropped or
// new question unanswered. An upgrade to an unknown, the same, an older or an unconnected
// version is refused by name. Every name and answer is made up.

import { describe, expect, it } from 'vitest';
import {
  BRAND_VOICE_FORM,
  VOICE_V5,
  carryVoiceAnswers,
  currentQuestionnaireRelease,
  loadVoiceDefinition,
  planVoiceUpgrade,
  questionnaireRelease,
  registerQuestionnaireRelease,
  type VoiceDefinition,
} from '../../packages/core-records/src/voice/index.ts';
import {
  ADDED,
  AREA,
  FIRST,
  FIRST_ANSWERS,
  FIRST_VERSION,
  HUMOUR_FIRST,
  HUMOUR_SECOND,
  NAME,
  REACH_SECOND,
  SECOND,
  SECOND_MAPPING,
  SECOND_VERSION,
  WORDS,
  said,
} from './brand-voice-upgrade-releases.ts';

const FORM = BRAND_VOICE_FORM;

/** The second release again under another version, its options recoded as `options` says. */
const third = (
  version: string,
  options: Readonly<Record<string, Record<string, string>>>,
): VoiceDefinition =>
  loadVoiceDefinition({
    bank: {
      version,
      questions: SECOND.questions.map((asked) => ({
        code: asked.code,
        source_id: asked.sourceId,
        section: asked.section,
        prompt: asked.prompt,
        type: asked.bankKind,
        options: asked.options.map((option) => ({
          code: options[asked.sourceId]?.[option.code] ?? option.code,
          text: option.text,
        })),
      })),
    },
    display: { version, overrides: {} },
  });

/** One tick question whose options all read the same label, under `version`. */
const others = (version: string, codes: readonly string[]): VoiceDefinition =>
  loadVoiceDefinition({
    bank: {
      version,
      questions: [
        {
          code: 'madeup_others',
          source_id: 'madeup-7',
          section: 'Made-up section',
          prompt: 'Which of these apply?',
          type: 'tick',
          options: codes.map((code) => ({ code, text: 'Other' })),
        },
      ],
    },
    display: { version, overrides: {} },
  });

describe('the questionnaire release registry', () => {
  it('ships brand voice v5 as the current release, looked up by its version', () => {
    expect(currentQuestionnaireRelease(FORM).version).toBe(VOICE_V5.version);
    expect(questionnaireRelease(FORM, VOICE_V5.version)?.definition).toBe(VOICE_V5);
    expect(questionnaireRelease(FORM, 'madeup-2026-12-09-v9')).toBeUndefined();
    expect(questionnaireRelease('another-form', VOICE_V5.version)).toBeUndefined();
  });

  it('keeps every release and moves current to the one registered as current', () => {
    registerQuestionnaireRelease({ form: FORM, definition: FIRST, current: true });
    expect(currentQuestionnaireRelease(FORM).version).toBe(FIRST_VERSION);
    registerQuestionnaireRelease({
      form: FORM,
      definition: SECOND,
      mapping: SECOND_MAPPING,
      current: true,
    });
    expect(currentQuestionnaireRelease(FORM).version).toBe(SECOND_VERSION);
    for (const version of [VOICE_V5.version, FIRST_VERSION, SECOND_VERSION])
      expect(questionnaireRelease(FORM, version)?.version).toBe(version);
  });

  it('refuses a version registered twice, a mapping from an unknown version, and a mapped option that is not there or reads differently', () => {
    expect(() => registerQuestionnaireRelease({ form: FORM, definition: SECOND })).toThrow(
      /madeup-2026-12-02-v2 is already released/u,
    );
    expect(() =>
      registerQuestionnaireRelease({
        form: FORM,
        definition: third('madeup-2026-12-03-v3', {}),
        mapping: { from: 'madeup-2026-12-09-v9', options: {} },
      }),
    ).toThrow(/maps from madeup-2026-12-09-v9, which is not released/u);
    expect(() =>
      registerQuestionnaireRelease({
        form: FORM,
        definition: third('madeup-2026-12-03-v3', {}),
        mapping: {
          from: SECOND_VERSION,
          options: { 'madeup-2': { opt_madeup_zz: 'opt_madeup_b1' } },
        },
      }),
    ).toThrow(/madeup-2: opt_madeup_zz is not an option of madeup-2026-12-02-v2/u);
    expect(() =>
      registerQuestionnaireRelease({
        form: FORM,
        definition: third('madeup-2026-12-03-v3', {}),
        mapping: {
          from: SECOND_VERSION,
          options: { 'madeup-2': { opt_madeup_b1: 'opt_madeup_b2' } },
        },
      }),
    ).toThrow(/madeup-2: opt_madeup_b1 reads "Phone" but opt_madeup_b2 reads "Email"/u);
  });

  it('refuses a release whose unchanged question recodes an option its mapping does not translate', () => {
    const recoded = loadVoiceDefinition({
      bank: {
        version: 'madeup-2026-12-04-v4',
        questions: [
          {
            code: REACH_SECOND,
            source_id: 'madeup-2',
            section: 'Made-up section',
            prompt: 'How do people reach you first?',
            type: 'pick',
            options: [
              { code: 'opt_madeup_c1', text: 'Phone' },
              { code: 'opt_madeup_b2', text: 'Email' },
              { code: 'opt_madeup_b3', text: 'Something else' },
            ],
          },
        ],
      },
      display: { version: 'madeup-2026-12-04-v4', overrides: {} },
    });
    expect(() =>
      registerQuestionnaireRelease({
        form: FORM,
        definition: recoded,
        mapping: { from: SECOND_VERSION, options: {} },
      }),
    ).toThrow(/madeup-2: opt_madeup_b1 has no code in madeup-2026-12-04-v4/u);
    expect(questionnaireRelease(FORM, 'madeup-2026-12-04-v4')).toBeUndefined();
  });

  it('refuses a release whose mapping sends two options of an unchanged question to one code, explicitly or beside a kept code', () => {
    const from = 'madeup-2026-12-05-v5';
    registerQuestionnaireRelease({
      form: FORM,
      definition: others(from, ['opt_madeup_o1', 'opt_madeup_o2']),
    });
    const collapsing = 'madeup-2026-12-06-v6';
    expect(() =>
      registerQuestionnaireRelease({
        form: FORM,
        definition: others(collapsing, ['opt_madeup_o3', 'opt_madeup_o4']),
        mapping: {
          from,
          options: {
            'madeup-7': { opt_madeup_o1: 'opt_madeup_o3', opt_madeup_o2: 'opt_madeup_o3' },
          },
        },
      }),
    ).toThrow(
      /^questionnaire release madeup-2026-12-06-v6: madeup-7: opt_madeup_o1 and opt_madeup_o2 both map to opt_madeup_o3$/u,
    );
    const beside = 'madeup-2026-12-07-v7';
    expect(() =>
      registerQuestionnaireRelease({
        form: FORM,
        definition: others(beside, ['opt_madeup_o2', 'opt_madeup_o4']),
        mapping: { from, options: { 'madeup-7': { opt_madeup_o1: 'opt_madeup_o2' } } },
      }),
    ).toThrow(
      /^questionnaire release madeup-2026-12-07-v7: madeup-7: opt_madeup_o1 and opt_madeup_o2 both map to opt_madeup_o2$/u,
    );
    expect(questionnaireRelease(FORM, collapsing)).toBeUndefined();
    expect(questionnaireRelease(FORM, beside)).toBeUndefined();
  });
});

describe("carrying a client's answers to a later release", () => {
  it('carries the unchanged answers with option codes translated and leaves changed, dropped and new questions unanswered', () => {
    const before = structuredClone(FIRST_ANSWERS);
    const carry = carryVoiceAnswers(FORM, FIRST_VERSION, SECOND_VERSION, FIRST_ANSWERS);
    expect(carry.ok).toBe(true);
    if (!carry.ok) return;
    expect(carry.answers).toEqual({
      [NAME]: said('Made-up Joinery', '', 'Trading name'),
      [REACH_SECOND]: said('opt_madeup_b2', '', 'Mostly email'),
    });
    expect(carry.carried.toSorted()).toEqual([NAME, REACH_SECOND].toSorted());
    expect(carry.notCarried.toSorted()).toEqual([AREA, HUMOUR_FIRST, WORDS].toSorted());
    for (const code of [WORDS, HUMOUR_SECOND, ADDED])
      expect(carry.answers).not.toHaveProperty(code);
    expect(FIRST_ANSWERS).toEqual(before);
  });

  it('carries nothing a question has no answer for, and an empty set to an empty set', () => {
    const carry = carryVoiceAnswers(FORM, FIRST_VERSION, SECOND_VERSION, {});
    expect(carry).toEqual({ ok: true, answers: {}, carried: [], notCarried: [] });
  });

  it('refuses by name an unknown version, the same version, an older version and one no mapping reaches', () => {
    expect(planVoiceUpgrade(FORM, FIRST_VERSION, 'madeup-2026-12-09-v9')).toEqual({
      ok: false,
      reason: 'unknown-version',
    });
    expect(planVoiceUpgrade(FORM, SECOND_VERSION, SECOND_VERSION)).toEqual({
      ok: false,
      reason: 'not-newer',
    });
    expect(planVoiceUpgrade(FORM, SECOND_VERSION, FIRST_VERSION)).toEqual({
      ok: false,
      reason: 'not-newer',
    });
    expect(planVoiceUpgrade(FORM, VOICE_V5.version, SECOND_VERSION)).toEqual({
      ok: false,
      reason: 'not-reachable',
    });
    expect(carryVoiceAnswers(FORM, SECOND_VERSION, FIRST_VERSION, {})).toEqual({
      ok: false,
      reason: 'not-newer',
    });
  });
});
