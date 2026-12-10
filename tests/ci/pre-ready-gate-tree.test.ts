// SPDX-License-Identifier: AGPL-3.0-only
// The pre-ready gate's steps that run main's own checks over a tree: changed-
// file lint, named-suite registration and behaviour test names. Each runs in
// a private clone of this repository's HEAD, with one planted commit per
// case; the git-only steps are in pre-ready-gate.test.ts.

import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
// @ts-expect-error -- the gate is a plain JavaScript module, as lanes run it
import * as gate from '../../scripts/pre-ready-steps.mjs';
// @ts-expect-error -- the gate is a plain JavaScript module, as lanes run it
import { gate as wholeGate } from '../../scripts/pre-ready.mjs';

const { behaviourNames, changedLint, suiteRegistration } = gate;
const root = join(import.meta.dirname, '../..');
const SLOW = 120_000;
const TRAILERS = 'Assisted-by: LLM\nAgent-model: claude-opus-5-5\nAgent-tool: Claude Code';

let tree = '';
let base = '';
const commits: Record<string, string> = {};
const git = (...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-C',
      tree,
      '-c',
      'user.name=Gate Case',
      '-c',
      'user.email=gate-case@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { encoding: 'utf8' },
  ).trim();

/** One commit on top of the base, holding `files`; returns its sha. */
const plant = (files: Record<string, string>): string => {
  git('checkout', '-q', '--detach', base);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), text);
  }
  git('add', '-A', '--', ...Object.keys(files));
  git('commit', '-q', '--no-verify', '-m', `test: planted case\n\n${TRAILERS}`);
  return git('rev-parse', 'HEAD');
};
// The preflight refuses a detached head, as a lane's ticket has its own branch.
const BRANCH = `pre-ready-case-${String(process.pid)}`;
const at = (name: string) => {
  git('checkout', '-q', '-B', BRANCH, commits[name] ?? '');
  return { cwd: tree, tools: tree, base, head: commits[name] ?? '' };
};

beforeAll(() => {
  tree = mkdtempSync(join(tmpdir(), 'pre-ready-tree-'));
  const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', root, tree]);
  git('checkout', '-q', '--detach', head);
  git('branch', '-f', 'main', head);
  git('update-ref', 'refs/remotes/origin/main', head);
  // The gate fetches main. Keep its remote and all planted refs inside this clone.
  git('remote', 'set-url', 'origin', tree);
  symlinkSync(join(root, 'node_modules'), join(tree, 'node_modules'));
  base = git('rev-parse', 'HEAD');
  commits['clean'] = plant({
    'tests/ci/planted-clean.test.ts':
      "import { expect, it } from 'vitest';\n\nit('adds up', () => {\n  expect(1 + 1).toBe(2);\n});\n",
  });
  commits['unformatted'] = plant({
    'tests/ci/planted-unformatted.test.ts':
      "import { expect, it } from 'vitest'\nit('adds up',()=>{expect(1+1).toBe(2)})\n",
  });
  commits['unnamed'] = plant({
    'tests/reads/planted-database.test.ts':
      "import { expect, it } from 'vitest';\nimport '../support/fresh-database.ts';\n\nit('adds up', () => {\n  expect(1 + 1).toBe(2);\n});\n",
  });
  // A changed file whose name starts with a dash, at the root, where git names it bare.
  commits['dashNamed'] = plant({ '-dash-named.mjs': 'export const sum = 1 + 1;\n' });
  const title = ['So', 'l proof: a planted title'].join('');
  commits['reviewTitle'] = plant({
    'tests/ci/planted-title.test.ts': `import { expect, it } from 'vitest';\n\nit('${title}', () => {\n  expect(1 + 1).toBe(2);\n});\n`,
  });
}, SLOW);

afterAll(() => {
  if (tree === '') return;
  rmSync(tree, { recursive: true, force: true });
});

it('keeps planted refs and worktree locks in a private clone', () => {
  expect(git('rev-parse', '--path-format=absolute', '--git-common-dir')).toBe(
    realpathSync(join(tree, '.git')),
  );
  expect(git('remote', 'get-url', 'origin')).toBe(tree);
});

it(
  '(b) changed-file lint is red for an unformatted file and green for a clean one',
  () => {
    const red = changedLint(at('unformatted'));
    expect(red.ok).toBe(false);
    expect(red.message).toContain('planted-unformatted.test.ts');
    const green = changedLint(at('clean'));
    expect(green.ok, green.message).toBe(true);
    const dashed = changedLint(at('dashNamed'));
    expect(dashed.ok, dashed.message).toBe(true);
  },
  SLOW,
);

it(
  '(c) suite registration is red for an unnamed database suite and green for a pure one',
  () => {
    const red = suiteRegistration(at('unnamed'));
    expect(red.ok).toBe(false);
    expect(red.message).toContain('planted-database.test.ts');
    const green = suiteRegistration(at('clean'));
    expect(green.ok, green.message).toBe(true);
  },
  SLOW,
);

it(
  '(f) behaviour test names are red for a title citing a reviewer and green otherwise',
  () => {
    const red = behaviourNames(at('reviewTitle'));
    expect(red.ok).toBe(false);
    expect(red.message).toContain('planted-title.test.ts');
    const green = behaviourNames(at('clean'));
    expect(green.ok, green.message).toBe(true);
  },
  SLOW,
);

it(
  'judges the committed head when the working tree changes during the gate',
  () => {
    const { head } = at('unformatted');
    const file = join(tree, 'tests/ci/planted-unformatted.test.ts');
    const lines: string[] = [];
    const result = wholeGate(
      { cwd: tree, base, head, skip: true, pr: { body: '', labels: '', openIssues: '' } },
      (line: string) => {
        lines.push(line);
        // After admission, the lane formats the file without committing it.
        if (line.startsWith('pre-ready: (preflight)')) {
          writeFileSync(
            file,
            "import { expect, it } from 'vitest';\n\nit('adds up', () => {\n  expect(1 + 1).toBe(2);\n});\n",
          );
        }
      },
    );
    git('checkout', '-q', '--', '.');
    expect(result.ok).toBe(false);
    expect(result.failed, lines.join('\n')).toBe('b');
    expect(lines.join('\n')).toContain('planted-unformatted.test.ts');
  },
  SLOW,
);

it(
  'is red when the working tree is left changed after admission, though the head passes',
  () => {
    const { head } = at('clean');
    const body = [
      'Reviewer: Codex',
      'Model: gpt-6-sol',
      `Head SHA: ${head}`,
      'Verdict: approve',
      '',
      'Review checkpoint',
      '  branch:      work',
      '  base:        main',
      `  head:        ${head}`,
      '  commits:     1',
      '',
      'Code review: no findings',
      '',
      `Security review: run against ${head}, no findings`,
    ].join('\n');
    const pr = {
      body,
      labels: '',
      openIssues: '',
      changedFiles: 'tests/ci/planted-clean.test.ts',
      agentModels: 'claude-opus-5-5',
    };
    const lines: string[] = [];
    const result = wholeGate({ cwd: tree, base, head, skip: true, pr }, (line: string) => {
      lines.push(line);
      // After admission, the lane edits a file and leaves it uncommitted.
      if (line.startsWith('pre-ready: (preflight)')) {
        writeFileSync(join(tree, 'tests/ci/planted-clean.test.ts'), '// an edit\n');
      }
    });
    git('checkout', '-q', '--', '.');
    expect(result.ok).toBe(false);
    expect(result.failed, lines.join('\n')).toBe('unchanged');
    expect(lines.join('\n')).toContain('(g) merge-tree against origin/main: green');
  },
  SLOW,
);

it(
  'removes a snapshot left behind by a gate that was killed',
  () => {
    const { head } = at('clean');
    const common = git('rev-parse', '--path-format=absolute', '--git-common-dir');
    // A process that has exited, so its pid names no running gate.
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    const stale = join(common, 'pre-ready', `head-${gone}-killed`);
    mkdirSync(join(common, 'pre-ready'), { recursive: true });
    git('worktree', 'add', '-q', '--detach', stale, head);
    try {
      wholeGate(
        { cwd: tree, base, head, skip: true, pr: { body: '', labels: '', openIssues: '' } },
        () => {},
      );
      expect(existsSync(stale)).toBe(false);
      expect(git('worktree', 'list', '--porcelain')).not.toContain(stale);
    } finally {
      if (existsSync(stale)) git('worktree', 'remove', '--force', stale);
    }
  },
  SLOW,
);

it(
  'leaves alone a link that only looks like a killed run’s snapshot',
  () => {
    const { head } = at('clean');
    const common = git('rev-parse', '--path-format=absolute', '--git-common-dir');
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    // Another lane's worktree, holding uncommitted work.
    const kept = mkdtempSync(join(tmpdir(), 'pre-ready-kept-'));
    git('worktree', 'add', '-q', '--detach', kept, head);
    const link = join(common, 'pre-ready', `head-${gone}-link`);
    mkdirSync(join(common, 'pre-ready'), { recursive: true });
    writeFileSync(join(kept, 'work.txt'), 'uncommitted\n');
    symlinkSync(kept, link);
    try {
      wholeGate(
        { cwd: tree, base, head, skip: true, pr: { body: '', labels: '', openIssues: '' } },
        () => {},
      );
      expect(existsSync(join(kept, 'work.txt'))).toBe(true);
    } finally {
      rmSync(link, { force: true });
      if (existsSync(kept)) git('worktree', 'remove', '--force', kept);
      git('worktree', 'prune');
    }
  },
  SLOW,
);
