// SPDX-License-Identifier: AGPL-3.0-only
//
// #2714 criteria 4 and 5. Readiness is 80 percent of the set's questions answered, counted as
// the voice app's v5 counts it (src/questionnaire.ts submissionReadiness: every question, shown
// or not, answered when its main, follow-up or note has text). A hidden question's kept answer
// is never deleted. And the module is pure: no database, network, clock or file read.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSync } from '@swc/core';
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

/** A planted file's text, one argument per line. */
const lines = (...each: string[]): string => `${each.join('\n')}\n`;

describe('imports are read as the language reads them', () => {
  it('a continued line is followed, and a comment or a string is not an import', () => {
    const planted = mkdtempSync(join(tmpdir(), 'voice-purity-'));
    try {
      writeFileSync(
        join(planted, 'index.ts'),
        lines(
          "export * from './cl\\",
          "ock.ts';",
          "// from './comment-only.ts'",
          "export const t = `import './template-only.ts'`;",
        ),
      );
      writeFileSync(
        join(planted, 'clock.ts'),
        lines(
          "import { readFileSync } from 'node:\\",
          "fs';",
          'export type R = typeof readFileSync;',
          'export const at = D\\u0061te.now();',
        ),
      );
      writeFileSync(join(planted, 'comment-only.ts'), lines('export const at = Date.now();'));
      writeFileSync(join(planted, 'template-only.ts'), lines('export const at = Date.now();'));
      expect(pureFiles(planted)).toEqual(['clock.ts', 'index.ts']);
      expect(importProblems(planted)).toEqual(['clock.ts imports node:fs']);
      expect(globalProblems(planted)).toEqual(['clock.ts']);
    } finally {
      rmSync(planted, { recursive: true, force: true });
    }
  });
});

/**
 * What one file names, read by a real parser (swc, as the build reads TypeScript), never by
 * pattern: the modules it imports or re-exports statically, whether it loads one at run time
 * (`import()` or `require`), and every identifier it uses, escapes decoded. A comment or a
 * string that only looks like an import is not one; a specifier continued across a line is.
 */
interface ModuleFacts {
  readonly specifiers: readonly string[];
  readonly loadsAtRunTime: boolean;
  readonly identifiers: ReadonlySet<string>;
}

type AstNode = { readonly type?: unknown; readonly [key: string]: unknown };

const STATIC_SOURCES = new Set([
  'ImportDeclaration',
  'ExportAllDeclaration',
  'ExportNamedDeclaration',
]);

function factsOf(dir: string, name: string): ModuleFacts {
  const program = parseSync(readFileSync(join(dir, name), 'utf8'), { syntax: 'typescript' });
  const specifiers: string[] = [];
  const identifiers = new Set<string>();
  let loadsAtRunTime = false;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const one of node) visit(one);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const at = node as AstNode;
    const source = at['source'] as { readonly value?: unknown } | null | undefined;
    if (STATIC_SOURCES.has(String(at.type)) && typeof source?.value === 'string') {
      specifiers.push(source.value);
    }
    const callee = at['callee'] as AstNode | undefined;
    if (at.type === 'CallExpression' && callee !== undefined) {
      loadsAtRunTime ||=
        callee.type === 'Import' || (callee.type === 'Identifier' && callee['value'] === 'require');
    }
    if (at.type === 'Identifier' && typeof at['value'] === 'string') identifiers.add(at['value']);
    for (const value of Object.values(at)) visit(value);
  };
  visit(program.body);
  return { specifiers, loadsAtRunTime, identifiers };
}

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
    for (const target of factsOf(dir, name).specifiers) {
      const own = /^\.\/([\w.-]+\.ts)$/u.exec(target)?.[1];
      if (own !== undefined) walk(own);
    }
  };
  walk('index.ts');
  return [...seen].toSorted();
}

/** Each import in a pure file that is not one of its own files or a content file. */
function importProblems(dir: string): readonly string[] {
  return pureFiles(dir).flatMap((name) => {
    const facts = factsOf(dir, name);
    const outside = facts.specifiers
      .filter((target) => !/^\.\/[\w.-]+\.(?:ts|json)$/u.test(target))
      .map((target) => `${name} imports ${target}`);
    return facts.loadsAtRunTime ? outside.concat(`${name} loads a module at run time`) : outside;
  });
}

/** Names a pure file may not use: a clock, the network, the environment or a timer. */
const BANNED_NAMES = new Set([
  'Date',
  'performance',
  'crypto',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'process',
  'globalThis',
  'setTimeout',
  'setInterval',
  'queueMicrotask',
]);

/**
 * The pure files that name a clock, randomness, the network, the environment or a timer: by
 * the text with its line comments taken out, as before, and by the parsed identifiers, so a
 * name written with escapes is caught too.
 */
function globalProblems(dir: string): readonly string[] {
  const banned =
    /\b(?:Date|performance|Math\.random|crypto|fetch|XMLHttpRequest|WebSocket|process|globalThis|setTimeout|setInterval|queueMicrotask)\b/u;
  return pureFiles(dir).filter((name) => {
    const { identifiers } = factsOf(dir, name);
    const named = [...identifiers].some((one) => BANNED_NAMES.has(one));
    const random = identifiers.has('Math') && identifiers.has('random');
    return (
      named ||
      random ||
      banned.test(readFileSync(join(dir, name), 'utf8').replaceAll(/\/\/.*$/gmu, ''))
    );
  });
}
