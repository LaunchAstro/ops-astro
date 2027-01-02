// SPDX-License-Identifier: AGPL-3.0-only
//
// A script under `tests/` that nothing starts goes red here (#4137), unless the list below says
// why nobody starts it. The list may only shrink: a name that is started now, or is gone, is red
// as well. A new script belongs in a test, a check step or a workflow, not on the list.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { unstarted } from './started-scripts.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

const WAITS = 'holds checks and waits for a place in a run, #4137';
const TOOL = 'a tool for use by hand, it judges nothing of the product';
const MOCKUP = "compares with the mockup, whose files aren't here";
const HELPER = 'a helper another file takes up by a pattern or a page';

const NOT_STARTED: Readonly<Record<string, string>> = {
  'tests/api/c40-password-set-races-containers.mjs': WAITS,
  'tests/api/receipt-link-credential-crossings-named.audit.mjs': WAITS,
  'tests/browser/board-search-escape-fixture.tsx': HELPER,
  'tests/browser/d06-mounted.mjs': WAITS,
  'tests/browser/restart-legs.mjs': WAITS,
  'tests/browser/slice-acceptance.mjs': WAITS,
  'tests/ci/audit-proof-936-1.check.sh': WAITS,
  'tests/ci/container-run-cleanup-fixture.ts': HELPER,
  'tests/ci/db-ready-race.mjs': TOOL,
  'tests/ci/description-edit-planted-check.mjs': WAITS,
  'tests/ci/no-size-gate-claim.sh': WAITS,
  'tests/ci/pr-body-size-report.sh': WAITS,
  'tests/ci/session-list-suites-skip-without-database.check.sh': WAITS,
  'tests/ci/ten-green-runs.mjs': TOOL,
  'tests/harness/agent-loop-reaches-no-network.confined.ts': HELPER,
  'tests/support/temp-guard-fixture/planted.fixture.ts': HELPER,
  'tests/surfaces/negative-column-hover.tsx': HELPER,
  'tests/surfaces/online-listener-removed.setup.ts': HELPER,
  'tests/surfaces/search-and-dock-in-a-browser-check.mjs': WAITS,
  'tests/surfaces/term-tip-test-detects-invisible-tooltip.mjs': WAITS,
  'tests/visual/charts-mockup.ts': MOCKUP,
  'tests/visual/client-board-browser.ts': WAITS,
  'tests/visual/dock-panels-mockup.ts': MOCKUP,
  'tests/visual/leads-browser.ts': WAITS,
  'tests/visual/projects-task-states.ts': TOOL,
  'tests/visual/run-client-login-menu.ts': TOOL,
  'tests/visual/run-client-references.ts': TOOL,
};

/** This file names every script on its list, and would count as the one that starts them. */
const THIS_FILE = 'tests/ci/every-test-script-is-started.test.ts';

function trackedFiles(): ReadonlyMap<string, string> {
  const listed = spawnSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  expect(listed.status, listed.stderr).toBe(0);
  const wanted = listed.stdout
    .split('\0')
    .filter((path) =>
      /^(?:(?:tests|scripts|deploy)\/.*\.(?:mjs|tsx?|js|sh)|\.(?:github|husky)\/.*|package\.json|vitest\.config\.ts)$/u.test(
        path,
      ),
    );
  const textOf = (path: string): string =>
    path === THIS_FILE ? "import './started-scripts.ts';" : readFileSync(join(root, path), 'utf8');
  return new Map(wanted.map((path) => [path, textOf(path)]));
}

it('every script under tests/ is started by something, or the list says why not', () => {
  expect(unstarted(trackedFiles())).toStrictEqual(Object.keys(NOT_STARTED).toSorted());
}, 60_000);

/** A small repository: `run.mjs` is the script in question, and `more` is what stands around it. */
const around = (more: Readonly<Record<string, string>>): readonly string[] =>
  unstarted(new Map(Object.entries({ 'tests/a/run.mjs': 'check();', ...more })));
const packageWith = (command: string): string =>
  JSON.stringify({ scripts: { 'verify:run': command, check: 'pnpm run verify:run' } });

it.each([
  ['nothing names it', {}],
  ['a test only reads its text', { 'tests/a.test.ts': "spawn('x');\nreadFileSync('a/run.mjs');" }],
  ['only a comment names it', { 'tests/a.test.ts': "spawn('x');\n// node tests/a/run.mjs" }],
  ['a hand command nobody calls', { 'package.json': packageWith('node tests/a/run.mjs') }],
  ['a page names it', { 'docs/a.md': 'node tests/a/run.mjs' }],
])('a script is not started when %s', (_, more) => {
  expect(around(more)).toStrictEqual(['tests/a/run.mjs']);
});

it.each([
  ['a test imports it', { 'tests/a.test.ts': "import { check } from './a/run.mjs';" }],
  ['a test starts it', { 'tests/a.test.ts': "spawnSync('node', ['tests/a/run.mjs']);" }],
  [
    'a workflow calls its command through another',
    {
      'package.json': packageWith('node tests/a/run.mjs'),
      '.github/workflows/ci.yml': '      - run: pnpm run check',
    },
  ],
  [
    'a script that is started imports it',
    {
      'tests/a.test.ts': "spawnSync('node', ['scripts/b.mjs']);",
      'scripts/b.mjs': "import '../tests/a/run.mjs';",
    },
  ],
])('a script is started when %s', (_, more) => {
  expect(around(more)).toStrictEqual([]);
});

it('names the beginning nobody begins at, and not what hangs on it', () => {
  expect(around({ 'tests/a/all.mjs': "import './run.mjs';" })).toStrictEqual(['tests/a/all.mjs']);
});
