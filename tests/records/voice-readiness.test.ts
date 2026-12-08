// SPDX-License-Identifier: AGPL-3.0-only
//
// #2714 criteria 4 and 5. Readiness is 80 percent of the set's questions answered, counted as
// the voice app's v5 counts it (src/questionnaire.ts submissionReadiness: every question, shown
// or not, answered when its main, follow-up or note has text). A hidden question's kept answer
// is never deleted. And the module is pure: no database, network, clock or file read.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

describe('readiness at 80 percent of 146', () => {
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

describe('the module is pure, so the server and the web use it unchanged', () => {
  const DIR = join(import.meta.dirname, '../../packages/core-records/src/voice');

  it('the pure files are the ones voice/index.ts reaches, and the server’s answer store is not one', () => {
    const files = pureFiles(DIR);
    expect(files).toContain('index.ts');
    expect(files).toContain('rules.ts');
    expect(files).not.toContain('answers-store.ts');
    expect(readdirSync(DIR)).toContain('answers-store.ts');
  });

  it('imports only its own files and its two content files', () => {
    expect(importProblems(DIR)).toEqual([]);
  });

  it('reads no clock, randomness, network, environment or timer', () => {
    expect(globalProblems(DIR)).toEqual([]);
  });

  it('the loaded definition is frozen, so no caller can change it for another', () => {
    expect(Object.isFrozen(VOICE_V5)).toBe(true);
    expect(Object.isFrozen(VOICE_V5.questions[0])).toBe(true);
    expect(Object.isFrozen(VOICE_V5.questions[0]?.options)).toBe(true);
  });
});

describe('a planted folder is walked and refused as the module itself would be', () => {
  it('a file the index reaches is still refused an import from outside the folder, or a banned global', () => {
    const planted = mkdtempSync(join(tmpdir(), 'voice-purity-'));
    try {
      writeFileSync(join(planted, 'index.ts'), "export * from './rules.ts';\n");
      writeFileSync(
        join(planted, 'rules.ts'),
        "import { refuseCommand } from '../register.ts';\nexport const now = Date.now();\n",
      );
      writeFileSync(
        join(planted, 'outside-store.ts'),
        "import { x } from '../tenancy/database.ts';\n",
      );
      expect(pureFiles(planted)).toEqual(['index.ts', 'rules.ts']);
      expect(importProblems(planted)).toEqual(['rules.ts imports ../register.ts']);
      expect(globalProblems(planted)).toEqual(['rules.ts']);
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });

  it('a file reached through double quotes or a side-effect import is walked and checked too', () => {
    const planted = mkdtempSync(join(tmpdir(), 'voice-purity-'));
    try {
      writeFileSync(
        join(planted, 'index.ts'),
        'export * from "./clock.ts";\nimport \'./timer.ts\';\nimport "./store.ts";\n',
      );
      writeFileSync(join(planted, 'clock.ts'), 'export const at = Date.now();\n');
      writeFileSync(
        join(planted, 'timer.ts'),
        "setTimeout(() => null, 1);\nexport const first = ({ from: [1] })['from'][0];\nexport const label = 'x';\n",
      );
      writeFileSync(join(planted, 'store.ts'), 'import { x } from "../tenancy/database.ts";\n');
      expect(pureFiles(planted)).toEqual(['clock.ts', 'index.ts', 'store.ts', 'timer.ts']);
      expect(importProblems(planted)).toEqual(['store.ts imports ../tenancy/database.ts']);
      expect(globalProblems(planted)).toEqual(['clock.ts', 'timer.ts']);
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });
});

/**
 * The pure module's files: `index.ts` and every file it reaches through a `./` import, the
 * web's entry. The server's stores beside it write through the database and are never
 * reached from it, so they are outside these checks.
 */
function pureFiles(dir: string): readonly string[] {
  const seen = new Set<string>();
  const walk = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const target of specifiers(readFileSync(join(dir, name), 'utf8'))) {
      const own = /^\.\/([\w.-]+\.ts)$/u.exec(target)?.[1];
      if (own !== undefined) walk(own);
    }
  };
  walk('index.ts');
  return [...seen].toSorted();
}

/**
 * Every module a file names statically, in either quote: `import … from`, `export … from` and a
 * bare side-effect `import '…'`. The keyword stands alone, never inside a quoted key such as
 * `raw['from']`, and a specifier never runs past its line.
 */
function specifiers(text: string): readonly string[] {
  return Array.from(
    text.matchAll(/(?<![\w'".])(?:from|import)\s*(['"])([^'"\n]+)\1/gu),
    ([, , target]) => target ?? '',
  );
}

/** Each import in a pure file that is not one of its own files or a content file. */
function importProblems(dir: string): readonly string[] {
  return pureFiles(dir).flatMap((name) => {
    const text = readFileSync(join(dir, name), 'utf8');
    const outside = specifiers(text)
      .filter((target) => !/^\.\/[\w.-]+\.(?:ts|json)$/u.test(target))
      .map((target) => `${name} imports ${target}`);
    return /\bimport\s*\(|\brequire\s*\(/u.test(text)
      ? outside.concat(`${name} loads a module at run time`)
      : outside;
  });
}

/** The pure files that name a clock, randomness, the network, the environment or a timer. */
function globalProblems(dir: string): readonly string[] {
  const banned =
    /\b(?:Date|performance|Math\.random|crypto|fetch|XMLHttpRequest|WebSocket|process|globalThis|setTimeout|setInterval|queueMicrotask)\b/u;
  return pureFiles(dir).filter((name) =>
    banned.test(readFileSync(join(dir, name), 'utf8').replaceAll(/\/\/.*$/gmu, '')),
  );
}
