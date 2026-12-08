// SPDX-License-Identifier: AGPL-3.0-only
//
// #2714 criteria 4 and 5. Readiness is 80 percent of the set's questions answered, counted as
// the voice app's v5 counts it (src/questionnaire.ts submissionReadiness: every question, shown
// or not, answered when its main, follow-up or note has text). A hidden question's kept answer
// is never deleted. And the module is pure: no database, network, clock or file read.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  VOICE_V5,
  hasVoiceAnswer,
  questionShows,
  voiceProgress,
  voiceReadiness,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/index.ts';

const answered = (count: number, skip: ReadonlySet<string> = new Set()): VoiceAnswers =>
  Object.fromEntries(
    VOICE_V5.questions
      .filter((q) => !skip.has(q.code))
      .slice(0, count)
      .map((q) => [q.code, { main: '', followup: '', note: 'Answered' }]),
  );

describe('#2714 readiness at 80 percent of 146', () => {
  it('116 answered is not ready, 117 is', () => {
    expect(voiceReadiness(VOICE_V5, answered(116))).toEqual({
      answered: 116,
      total: 146,
      required: 117,
      remaining: 1,
      ready: false,
    });
    expect(voiceReadiness(VOICE_V5, answered(117))).toMatchObject({
      answered: 117,
      remaining: 0,
      ready: true,
    });
  });

  it('blank text, an empty list and answers to codes outside the bank do not count', () => {
    const blank = { main: ['  ', ''], followup: ' ', note: '\n' };
    const last = VOICE_V5.questions.at(-1)?.code ?? '';
    const answers = {
      ...answered(116),
      [last]: blank,
      q_unknown: { main: 'x', followup: '', note: '' },
    };
    expect(hasVoiceAnswer(blank)).toBe(false);
    expect(voiceReadiness(VOICE_V5, answers)).toMatchObject({ answered: 116, ready: false });
  });

  it("a hidden question's kept answer still counts and is never dropped", () => {
    const hidden = 'q_efa94d473048';
    const answers: VoiceAnswers = {
      ...answered(116, new Set([hidden])),
      q_c73049d1f561: { main: 'No', followup: '', note: '' },
      [hidden]: { main: 'Twice', followup: '', note: '' },
    };
    expect(questionShows(VOICE_V5, answers, hidden)).toBe(false);
    expect(voiceReadiness(VOICE_V5, answers)).toMatchObject({ ready: true });
    expect(answers[hidden]).toEqual({ main: 'Twice', followup: '', note: '' });
  });

  it('progress is counted per section, in section order, and sums to the whole', () => {
    const progress = voiceProgress(VOICE_V5, answered(30));
    expect(progress.sections.map((s) => s.section)).toEqual(VOICE_V5.sections.map((s) => s.title));
    expect(progress.sections.reduce((sum, s) => sum + s.total, 0)).toBe(146);
    expect(progress.sections.reduce((sum, s) => sum + s.answered, 0)).toBe(30);
    expect(progress).toMatchObject({ answered: 30, total: 146 });
  });
});

describe('#2714 the module is pure, so the server and the web use it unchanged', () => {
  const DIR = join(import.meta.dirname, '../../packages/core-records/src/voice');
  const sources = readdirSync(DIR).filter((name) => name.endsWith('.ts'));

  it('imports only its own files and its two content files', () => {
    expect(sources.length).toBeGreaterThan(0);
    for (const name of sources) {
      const text = readFileSync(join(DIR, name), 'utf8');
      for (const [, target] of text.matchAll(/\bfrom\s+'([^']+)'/gu)) {
        expect(target, `${name} imports ${target}`).toMatch(/^\.\/[\w.-]+\.(?:ts|json)$/u);
      }
      expect(text, name).not.toMatch(/\bimport\s*\(|\brequire\s*\(/u);
    }
  });

  it('reads no clock, randomness, network, environment or timer', () => {
    const banned =
      /\b(?:Date|performance|Math\.random|crypto|fetch|XMLHttpRequest|WebSocket|process|globalThis|setTimeout|setInterval|queueMicrotask)\b/u;
    for (const name of sources) {
      const code = readFileSync(join(DIR, name), 'utf8').replaceAll(/\/\/.*$/gmu, '');
      expect(code, name).not.toMatch(banned);
    }
  });

  it('the loaded definition is frozen, so no caller can change it for another', () => {
    expect(Object.isFrozen(VOICE_V5)).toBe(true);
    expect(Object.isFrozen(VOICE_V5.questions[0])).toBe(true);
    expect(Object.isFrozen(VOICE_V5.questions[0]?.options)).toBe(true);
  });
});
