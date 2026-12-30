// SPDX-License-Identifier: AGPL-3.0-only
//
// Final review round 1, lane FR1-DOCS: the doc statements the review found
// false at 6f13be8, held against the code they describe. Each case reads the
// code where it can, so a doc line that drifts from it again fails here.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { gitHistory } from '../support/git-history.ts';

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** One `##` section of a markdown file, from its heading to the next one. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start < 0) throw new Error(`no section "${heading}"`);
  const next = text.indexOf('\n## ', start + heading.length + 4);
  return text.slice(start, next < 0 ? undefined : next);
}

/** Prose with its line breaks folded, so a phrase is found across a wrap. */
const folded = (text: string): string => text.replaceAll(/\s+/gu, ' ');

describe('AUTHORITY.md on task.comment', () => {
  const authority = read('docs/local/AUTHORITY.md');

  it('says a trashed task is refused on both entries, and cites where', () => {
    expect(authority).not.toContain('Neither entry filters out a trashed task');
    const comments = folded(section(authority, 'Comments'));
    expect(comments).toMatch(/trashed task[^.]*NOT_FOUND/u);
    expect(comments).toContain('tests/acceptance/comment-rulings.test.ts');
    // The refusal the doc names is the one the handler makes.
    expect(read('packages/core-commands/src/commands/tasks-comment.ts')).toContain(
      'if (on.target.deleted_at !== null) return refused(refuseNotFound());',
    );
  });

  it('records internal-only agent comments as the owner ruling, not a pending choice', () => {
    expect(folded(authority)).not.toContain('awaits root or owner confirmation');
    expect(folded(authority)).toMatch(/Internal-only is Nathan's ruling/u);
    expect(read('packages/core-commands/src/commands/tasks-comment.ts')).toContain(
      "export const AGENT_AUDIENCES: ReadonlySet<string> = new Set<CommentAudience>(['internal']);",
    );
  });
});

describe('PROOFS.md "Open for the owner"', () => {
  const open = section(read('docs/local/PROOFS.md'), 'Open for the owner');

  it('no longer asks for migrations that are written and approved', () => {
    expect(open).not.toContain('Neither is written');
    expect(open).not.toContain('Two protected storage migrations');
    expect(read('migrations/0024_cap_envelope_currency_binding.sql')).toContain('Nathan approved');
  });

  it('counts the items it lists', () => {
    const words = ['zero', 'one', 'two', 'three', 'four', 'five'];
    const bullets = open.split('\n').filter((line) => line.startsWith('- **')).length;
    expect(open).toContain(`These ${words[bullets] ?? '?'} are open for Nathan.`);
  });
});

describe('API.md task.pickup row', () => {
  const row = read('docs/local/API.md')
    .split('\n')
    .find((line) => line.startsWith('| `task.pickup`'));

  it('names every code pickup and its handler refuse with directly', () => {
    const sources = [
      read('packages/core-runtime/src/pickup.ts'),
      read('packages/core-runtime/src/pickup-authority.ts'),
      read('packages/core-commands/src/commands/tasks-pickup.ts'),
    ].join('\n');
    const codes = new Set(
      [...sources.matchAll(/refuse(?:Command)?\(\s*'([A-Z_]+)'/gu)].map((match) => match[1]),
    );
    expect([...codes]).toEqual(expect.arrayContaining(['LEASE_HELD', 'SCOPE_NOT_GRANTED']));
    for (const code of codes) expect(row, code).toContain(`\`${code}\``);
  });
});

describe('the task.propose comment', () => {
  it('states the seven-day maximum rather than no bound', () => {
    // Comment text with its ` * ` line starts folded away.
    const source = read('packages/core-commands/src/commands/tasks-propose.ts').replaceAll(
      /\s*\n\s*\*\s?/gu,
      ' ',
    );
    expect(source).not.toMatch(/no\s+upper\s+bound/u);
    const before = source.slice(0, source.indexOf('export async function proposeOnTask'));
    expect(before.slice(before.lastIndexOf('/**'))).toContain('MAXIMUM_EXPIRY_SECONDS');
  });
});

describe('API.md on createApi', () => {
  it('calls executeRead required, as app.ts declares it', () => {
    const api = folded(read('docs/local/API.md'));
    expect(api).not.toMatch(/`executeRead` and `executeAgentCommand` are optional/u);
    expect(api).toContain('`executeCommand` and `executeRead` are required');
    expect(read('apps/api/app.ts')).toContain('readonly executeRead: ReadExecutor;');
  });
});

describe('CLI.md before a pickup', () => {
  it('names the decision refusal beside the operation one', () => {
    const cli = folded(read('docs/local/CLI.md'));
    expect(cli).toMatch(/`task\.decide` with `DELEGATION_EXCLUDES_DECISION`/u);
    expect(read('packages/core-commands/src/commands/agent-authority.ts')).toContain(
      "'DELEGATION_EXCLUDES_DECISION'",
    );
  });
});

describe('RUNTIME.md "Why the money is two columns"', () => {
  // Round 2 (R2-THERMO-49): since 0026 storage does refuse it, so the case
  // pins the handback as the first refusal and 0026's two constraints as the
  // storage one, each against the code that defines it.
  it('names the handback as the first refusal and 0026 as the storage one', () => {
    const money = folded(section(read('docs/local/RUNTIME.md'), 'Why the money is two columns'));
    expect(money).toMatch(/refuses it first[^.]*`ACTUAL_EXPENDITURE_UNSUPPORTED`/u);
    expect(read('packages/core-runtime/src/handback.ts')).toContain(
      "'ACTUAL_EXPENDITURE_UNSUPPORTED'",
    );
    const migration = read('migrations/0026_reservation_first_head_no_actual.sql');
    for (const constraint of [
      'reservations_first_head_no_actual',
      'reservations_actual_positive',
    ]) {
      expect(money).toContain(`\`${constraint}\``);
      expect(migration).toContain(`add constraint ${constraint} check`);
    }
  });
});

/** This tree, which a history read runs in only when it is a full clone. */
const root = fileURLToPath(new URL('../../', import.meta.url));

const git = (args: readonly string[], input?: string): string =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'ignore'],
  }).trim();

/** The characters that end a word around a hash: space, quotes, brackets. */
const BOUNDARY = /[\s`'"()[\]<>,;]/u;

/**
 * Where a word ends after a hash: a boundary, or a `.` that no word character
 * follows. A full stop ends a sentence; only a dot inside a word, as in
 * `REVIEW-<hash>.md`, marks a file name (R4-SURFACE-3).
 */
const WORD_END = /[\s`'"()[\]<>,;]|\.(?!\w)/u;

/**
 * Every hash-shaped token in `text`, except one inside a path or a name.
 *
 * A hash after `-` is exempt only where its word is a path or a file name
 * (it holds a `/` or a `.`, as `ops-astro-<hash>/` or `REVIEW-<hash>.md`) or a
 * record's upper-case name (`ROOT-<hash>`). Prose such as `pre-<hash>` or
 * `post-<hash>` is scanned, at the end of a sentence too: that is where
 * R1-SURFACE-41's two stale test comments hid.
 */
const hashTokens = (text: string): string[] =>
  [...text.matchAll(/(?<![\w/.])[0-9a-f]{7,40}(?![\w/-])/gu)]
    .filter((match) => {
      if (text[match.index - 1] !== '-') return true;
      const before = text.slice(0, match.index);
      let start = before.length;
      while (start > 0 && !BOUNDARY.test(before[start - 1] ?? '')) start -= 1;
      const after = text.slice(match.index);
      const stop = after.search(WORD_END);
      const word = text.slice(start, match.index + (stop < 0 ? after.length : stop));
      const path = /[/.]/u.test(word);
      const name = /^[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)*-$/u.test(before.slice(start));
      return !path && !name;
    })
    .map((match) => match[0]);

/**
 * A line that cites a head in prose: a whole comment line in a script or test
 * (`//`, `/*` or a block's ` * `), or a `describe` or `it` title.
 */
const isCommentLine = (line: string): boolean =>
  /^\s*(?:\/\/|\/\*|\*|(?:describe|it)(?:\.\w+)*\(\s*['`])/u.test(line);

describe('the #41 guard reads a hash after a dash', () => {
  it.each([
    ['The pre-abc1234 shape', ['abc1234']],
    ['the post-abc1234 grid', ['abc1234']],
    ['at abc1234 and def5678', ['abc1234', 'def5678']],
    ['`.local/ops-astro-abc1234/gate.log`', []],
    ['ops-astro-final-review-abc1234/', []],
    ['`REVIEW-RUNTIME-abc1234.md`', []],
    ['(ROOT-abc1234)', []],
    ['// the shape before pre-abc1234.', ['abc1234']],
    ['measured at post-abc1234. Then', ['abc1234']],
  ])('%s', (text, hashes) => {
    expect(hashTokens(text)).toEqual(hashes);
  });
});

describe.skipIf(gitHistory(root) !== 'full')(
  'commit hashes cited in docs, code comments and test titles',
  () => {
    // Every tracked file and the history, only read here; the case finds the hashes and judges them.
    let docs: readonly (readonly [file: string, text: string])[] = [];
    let scripts: readonly (readonly [file: string, text: string])[] = [];
    let history: ReadonlySet<string> = new Set();
    beforeAll(() => {
      docs = git(['ls-files', 'docs/*.md'])
        .split('\n')
        .filter(Boolean)
        .map((file) => [file, read(file)] as const);
      // Migrations are protected and keep the hashes they were written with.
      scripts = git(['ls-files', '*.ts', '*.tsx', '*.mjs', '*.js'])
        .split('\n')
        .filter((file) => file !== '' && !file.startsWith('migrations/'))
        .map((file) => [file, read(file)] as const);
      history = new Set(git(['rev-list', 'HEAD']).split('\n'));
    });

    it('resolve in the history of this head', () => {
      const cited: { readonly file: string; readonly hash: string }[] = [];
      // A hash inside a path names an evidence directory outside the
      // repository, filed under the head's name when it was recorded.
      for (const [file, text] of docs) {
        for (const hash of hashTokens(text)) cited.push({ file, hash });
      }
      // Comments in code and tests.
      for (const [file, text] of scripts) {
        for (const line of text.split('\n').filter((each) => isCommentLine(each))) {
          for (const hash of hashTokens(line)) cited.push({ file, hash });
        }
      }
      const hashes = [...new Set(cited.map((entry) => entry.hash))];
      // One line per hash: the full name and type, or "missing" for plain hex.
      const objects = git(['cat-file', '--batch-check'], `${hashes.join('\n')}\n`).split('\n');
      const commits = new Map<string, string>();
      for (const [index, line] of objects.entries()) {
        const [name, type] = line.split(' ');
        const hash = hashes[index];
        if (type === 'commit' && name !== undefined && hash !== undefined) commits.set(hash, name);
      }
      const unreachable = cited
        .filter(({ hash }) => commits.has(hash) && !history.has(commits.get(hash) ?? ''))
        .map(({ file, hash }) => `${file}: ${hash}`);
      expect(commits.size).toBeGreaterThan(0);
      expect(cited.some(({ file }) => !file.startsWith('docs/'))).toBe(true);
      expect(unreachable).toEqual([]);
    });
  },
);
