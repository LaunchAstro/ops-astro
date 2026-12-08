// SPDX-License-Identifier: AGPL-3.0-only
//
// #2714 criterion 3: a value is checked against its question's kind and control. A valid value
// passes; an unknown option code or a wrong shape is refused, and the refusal names the question.

import { describe, expect, it } from 'vitest';
import {
  VOICE_V5,
  applyVoiceAnswer,
  checkVoiceAnswer,
  loadVoiceDefinition,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/index.ts';

const v = (main: unknown, followup: unknown = '', note: unknown = '') => ({ main, followup, note });

// One v5 question per kind and per control, with a valid value and refused ones.
const CASES: {
  readonly name: string;
  readonly code: string;
  readonly valid: readonly unknown[];
  readonly refused: readonly unknown[];
  readonly answers?: VoiceAnswers;
}[] = [
  {
    name: 'yn',
    code: 'q_358ebad9bb6a',
    valid: [v('Yes', 'Loud colours'), v('No'), v('Not sure'), v('')],
    refused: [v('Maybe'), v(['Yes']), v(true)],
  },
  {
    name: 'short',
    code: 'q_05268226b798',
    valid: [v('People need help.')],
    refused: [v(['a']), v(3)],
  },
  {
    name: 'line',
    code: 'q_9b3091711feb',
    valid: [v('Acme Plumbing')],
    refused: [v(['Acme']), v(null)],
  },
  {
    name: 'pick',
    code: 'q_218b8b512372',
    valid: [v('opt_4936d42029db'), v('opt_b5ab5b4b05e4', 'Neighbours'), v('')],
    refused: [v('opt_unknown'), v(['opt_4936d42029db']), v('Clients')],
  },
  {
    name: 'pick, searchable dropdown',
    code: 'q_115e108b786e',
    valid: [v('opt_9654e61f7086', 'Sam Lee')],
    refused: [v('opt_nope')],
  },
  {
    name: 'tick',
    code: 'q_1ae197140bda',
    valid: [v(['opt_61e3b5d2b404', 'opt_8786b55b1e99']), v(['opt_29f4e9178b04']), v([]), v('')],
    refused: [
      v(['opt_61e3b5d2b404', 'opt_bogus']),
      v('opt_61e3b5d2b404'),
      v(['opt_61e3b5d2b404', 'opt_61e3b5d2b404']),
      v(['opt_29f4e9178b04', 'opt_61e3b5d2b404']),
    ],
  },
  {
    name: 'tick, exclusive option with another',
    code: 'q_e9032804adbb',
    valid: [v(['opt_f5eb4c59e8ee'])],
    refused: [v(['opt_f5eb4c59e8ee', 'opt_6d384f6a471f'])],
  },
  {
    name: 'likert',
    code: 'q_5ff15c0dfb3e',
    valid: [v('1'), v('5'), v('')],
    refused: [v('0'), v('6'), v(3), v('opt_fd7b8de36251')],
  },
  {
    name: 'repeatable-text',
    code: 'q_270322b82284',
    valid: [v(['Fast', 'Local', 'Honest']), v('An earlier single answer'), v([])],
    refused: [v([1, 2]), v({ rows: [] })],
  },
  {
    name: 'repeatable-fields',
    code: 'q_ee397d1525e7',
    valid: [v(['Offer: Tune-up\nPrice or range: $90', '']), v([])],
    refused: [v(['Tune-up costs $90']), v(['Price or range: $90\nOffer: Tune-up']), v('Offer: x')],
  },
  {
    name: 'repeatable-lines',
    code: 'q_42b7a4e751af',
    valid: [v('Acme Co\nhttps://example.org'), v('')],
    refused: [v(['Acme Co'])],
  },
  {
    name: 'dependent-priority',
    code: 'q_2eb5c221f61d',
    answers: { q_f9fc03ee668a: { main: ['opt_32b04073f74c'], followup: '', note: '' } },
    valid: [v('opt_54474b9c8fa6'), v('')],
    refused: [v('opt_4036e3e71cba'), v('opt_unknown'), v(['opt_54474b9c8fa6'])],
  },
  {
    name: 'paragraph-columns',
    code: 'q_942948ab6b8a',
    valid: [v('opt_8e83be3f66fe')],
    refused: [v(['opt_8e83be3f66fe']), v('opt_x')],
  },
  {
    name: 'website-words',
    code: 'q_2372a45964c7',
    valid: [v('Yes', 'Page URL: https://example.org/about\nWords to change:\nsynergy'), v('No')],
    refused: [v('synergy'), v(['Yes'])],
  },
];

describe('#2714 value validation per kind and control', () => {
  for (const { name, code, valid, refused, answers = {} } of CASES) {
    it(`${name} (${code}): valid values pass`, () => {
      for (const value of valid)
        expect(checkVoiceAnswer(VOICE_V5, answers, code, value)).toEqual({ ok: true, value });
    });
    it(`${name} (${code}): a wrong value is refused, naming the question`, () => {
      for (const value of refused) {
        const result = checkVoiceAnswer(VOICE_V5, answers, code, value);
        expect(result).toMatchObject({
          ok: false,
          code: 'VOICE_ANSWER_REFUSED',
          questionCode: code,
        });
        expect(result.ok ? '' : result.reason).toContain(code);
      }
    });
  }
});

describe('#2714 conditional-text', () => {
  it('conditional-text: Yes, No or Not sure only', () => {
    const def = loadVoiceDefinition({
      bank: {
        version: 't',
        source_commit: '',
        questions: [
          {
            code: 'c1',
            source_id: 's1',
            section: 'S',
            group: 'G',
            prompt: 'p',
            type: 'short',
            control: 'conditional-text',
            options: [],
            note: '',
            followup: 'Which phrase?',
            examples: [],
            optional_step: false,
          },
        ],
      },
      display: { version: 't', overrides: {} },
    });
    expect(checkVoiceAnswer(def, {}, 'c1', v('Yes', 'Good on ya'))).toMatchObject({ ok: true });
    expect(checkVoiceAnswer(def, {}, 'c1', v('Good on ya'))).toMatchObject({
      ok: false,
      questionCode: 'c1',
    });
  });
});

describe('#2714 answer shape and size', () => {
  it('every value needs main, followup and note, and nothing else', () => {
    const code = 'q_9b3091711feb';
    for (const value of [
      { main: 'x', followup: '' },
      { main: 'x', followup: '', note: 1 },
      { main: 'x', followup: '', note: '', extra: 'y' },
      null,
      'x',
      ['x'],
    ]) {
      expect(checkVoiceAnswer(VOICE_V5, {}, code, value)).toMatchObject({
        ok: false,
        questionCode: code,
      });
    }
  });

  it('S2729-1: a main list with holes is refused, naming the question, never thrown', () => {
    for (const code of ['q_270322b82284', 'q_ee397d1525e7', 'q_1ae197140bda']) {
      // A hole the JSON parser never makes, and one beside real rows.
      for (const main of [Object.assign([], { length: 1 }), Object.assign(['a'], { 2: 'b' })]) {
        const value = { main: main as unknown, followup: '', note: '' };
        expect(checkVoiceAnswer(VOICE_V5, {}, code, value)).toMatchObject({
          ok: false,
          code: 'VOICE_ANSWER_REFUSED',
          questionCode: code,
        });
      }
    }
  });

  it('an over-long text or too many rows is refused', () => {
    expect(checkVoiceAnswer(VOICE_V5, {}, 'q_9b3091711feb', v('x'.repeat(20_001)))).toMatchObject({
      ok: false,
    });
    expect(
      checkVoiceAnswer(VOICE_V5, {}, 'q_9b3091711feb', v('x', '', 'n'.repeat(20_001))),
    ).toMatchObject({ ok: false });
    expect(
      checkVoiceAnswer(VOICE_V5, {}, 'q_270322b82284', v(Array.from({ length: 201 }, () => 'r'))),
    ).toMatchObject({ ok: false });
  });
});

describe('#2714 unknown codes and applying an answer', () => {
  it('an unknown question code is refused, naming it', () => {
    expect(checkVoiceAnswer(VOICE_V5, {}, 'q_nope', v('x'))).toMatchObject({
      ok: false,
      code: 'VOICE_ANSWER_REFUSED',
      questionCode: 'q_nope',
    });
  });

  it('applyVoiceAnswer sets one answer, keeps every other and never changes its input', () => {
    const before: VoiceAnswers = { q_9b3091711feb: { main: 'Acme', followup: '', note: '' } };
    const result = applyVoiceAnswer(VOICE_V5, before, 'q_05268226b798', v('Leaks'));
    expect(result).toEqual({
      ok: true,
      answers: { ...before, q_05268226b798: { main: 'Leaks', followup: '', note: '' } },
    });
    expect(before).toEqual({ q_9b3091711feb: { main: 'Acme', followup: '', note: '' } });
    expect(applyVoiceAnswer(VOICE_V5, before, 'q_218b8b512372', v('opt_bad'))).toMatchObject({
      ok: false,
    });
  });
});
