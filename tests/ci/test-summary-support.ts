// SPDX-License-Identifier: AGPL-3.0-only
// Shared by tests/ci/test-summary*.test.ts: fixtures, scratch folders, the
// summariser run on fixtures, and a fake gh.
import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach } from 'vitest';

export const repo: string = resolve(import.meta.dirname, '../..');
export const script: string = join(repo, 'scripts/ci/test-summary.mjs');
export const fixtures: string = join(repo, 'tests/ci/fixtures/test-summary');
const scratches: string[] = [];
export const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'test-summary-'));
  scratches.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of scratches.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Later flags in `extra` win over the fixture run's; `env` over its environment.
export const summarise = (
  out: string,
  units: string[],
  extra: string[] = [],
  env: Record<string, string> = {},
): SpawnSyncReturns<string> =>
  spawnSync(
    process.execPath,
    [
      script,
      'build',
      '--out',
      out,
      '--runner',
      'precheck',
      '--run',
      'fixture-run',
      '--commit',
      'c0ffee',
      '--start',
      '990',
      '--end',
      '1300',
      '--load',
      join(fixtures, 'load.tsv'),
      ...units.flatMap((unit) => ['--unit', unit]),
      ...extra,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        TEST_RESULTS_DIR: resultsDir(out),
        TEST_RESULTS_EVENTS: '',
        ...env,
      },
    },
  );
// Each run's results log goes beside its summary in these tests.
export const resultsDir = (out: string): string => join(out, 'results');

export type File = {
  file: string;
  part: string | null;
  unit: string | null;
  result: string;
  seconds: number | null;
  test: string | null;
  assertion: string | null;
  loadOnly: boolean;
};
export type Summary = {
  schema: string;
  runner: string;
  run: string;
  commit: string;
  start: string;
  end: string;
  seconds: number;
  loadStart: number;
  loadPeak: number;
  outcome: string;
  files: File[];
  units: { unit: string; result: string; exit: number; seconds: number; step: string | null }[];
  reports: { key: string; result: string; issue: number | null; error: string | null }[];
};
export const read = (out: string): Summary =>
  JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as Summary;

// A fake gh: `issue list` prints the open issues in $FAKE_GH_OPEN, every
// call is logged to $FAKE_GH_LOG, and $FAKE_GH_FAIL makes create/comment fail.
export const fakeGh = (dir: string): string => {
  const gh = join(dir, 'gh');
  writeFileSync(
    gh,
    `#!/bin/sh
echo "$*" >> "$FAKE_GH_LOG"
case "$1 $2" in
"issue list") cat "$FAKE_GH_OPEN" ;;
"issue create") cat > "$(dirname "$FAKE_GH_LOG")/body.txt"; [ -n "$FAKE_GH_FAIL" ] && { echo "HTTP 403" >&2; exit 1; }; echo "https://github.com/o/r/issues/77" ;;
"issue comment") cat > "$(dirname "$FAKE_GH_LOG")/body.txt"; [ -n "$FAKE_GH_FAIL" ] && { echo "HTTP 403" >&2; exit 1; }; echo "https://github.com/o/r/issues/12#c1" ;;
"label create") ;;
"issue edit") ;;
esac
`,
  );
  chmodSync(gh, 0o755);
  return dir;
};

/** The summariser with these arguments and environment. */
export const tool = (args: string[], env: Record<string, string>): SpawnSyncReturns<string> =>
  spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
