// SPDX-License-Identifier: AGPL-3.0-only
//
// A suite that starts containers adds a network interface on the runner, and
// Chromium aborts a page load in flight with net::ERR_NETWORK_CHANGED when one
// appears (MP-1-4's capture drew nothing in 3 loads on runs 36793828887 and
// 36796131629). So `local checks` runs `pnpm check` with those suites left out
// and runs them in a step of their own after it, never beside the captures.

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const LIST = 'tests/ci/container-suites.json';
const HERE = 'tests/ci/container-suites-run-apart.test.ts';
const listed: readonly string[] = (JSON.parse(readFileSync(LIST, 'utf8')) as { suites: string[] })
  .suites;

// Read-only info and inspect calls add no network interface. Other commands
// remain conservative candidates, including calls with computed arguments.
const STARTS =
  /(?:spawn|spawnSync|execFile|execFileSync)\(\s*'docker',(?!\s*\[\s*'(?:info|inspect)'\s*[,\]])/u;

const testFiles = (): string[] =>
  readdirSync('tests', { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.test\.tsx?$/u.test(file))
    .map((file) => join('tests', file));

/** A relative module a file imports, statically or dynamically, or re-exports. */
const IMPORTS = /\b(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/gu;

/** Docker starts and existing relative imports in one module. */
function moduleAt(file: string): { starts: boolean; imports: string[] } {
  const text = readFileSync(file, 'utf8');
  return {
    starts: STARTS.test(text),
    imports: [...text.matchAll(IMPORTS)]
      .map(([, spec = '']) => relative('.', resolve(dirname(file), spec)))
      .filter((path) => existsSync(path)),
  };
}

/** Read each reachable module once, then carry starts back through its importers, cycles included. */
function containerStarters(files: readonly string[]): string[] {
  const seen = new Set<string>();
  const importers = new Map<string, Set<string>>();
  const starting = new Set<string>();
  const todo = [...files];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const { starts, imports } = moduleAt(next);
    if (starts) starting.add(next);
    for (const dependency of imports) {
      const parents = importers.get(dependency) ?? new Set<string>();
      parents.add(next);
      importers.set(dependency, parents);
    }
    todo.push(...imports);
  }
  const pending = [...starting];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const parent of importers.get(next) ?? []) {
      if (starting.has(parent)) continue;
      starting.add(parent);
      pending.push(parent);
    }
  }
  return files.filter((file) => starting.has(file));
}

/** The `local checks` job's steps, as the workflow writes them. */
function localCheckSteps(): string[] {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const job = ci.slice(ci.indexOf('\n  check:\n'), ci.indexOf('\n  database-gate:\n'));
  return job.split(/\n {6}- /u).slice(1);
}

describe('suites that start containers run apart from the browser captures', () => {
  it('lists every suite that starts a container, and only files that exist', () => {
    const starting = containerStarters(testFiles());
    expect(starting.length).toBeGreaterThan(0);
    expect(listed.toSorted()).toStrictEqual(starting.toSorted());
  });

  it('leaves them out of `pnpm check` in local checks and runs them in a later step', () => {
    const steps = localCheckSteps();
    const check = steps.findIndex((step) => /^run: pnpm check\b/mu.test(step));
    expect(check).toBeGreaterThan(-1);
    expect(steps[check]).toMatch(/CONTAINER_SUITES: apart/u);
    const apart = steps.findIndex((step) => step.includes(LIST) && /vitest run/u.test(step));
    expect(apart).toBeGreaterThan(check);
    expect(steps[apart]).not.toMatch(/CONTAINER_SUITES/u);
  });

  it('is the list vitest leaves out when asked', async () => {
    // vitest itself resolves which files a run takes, with and without the switch.
    const runs = async (apart: boolean): Promise<string[]> => {
      const env = { ...process.env };
      delete env['CONTAINER_SUITES'];
      if (apart) env['CONTAINER_SUITES'] = 'apart';
      const { stdout } = await promisify(execFile)(
        'node_modules/.bin/vitest',
        ['list', '--filesOnly', ...listed, HERE],
        {
          encoding: 'utf8',
          env,
        },
      );
      return stdout.split('\n').filter((line) => line.startsWith('tests/'));
    };
    const [apart, together] = await Promise.all([runs(true), runs(false)]);
    expect(apart).toStrictEqual([HERE]);
    // Control: without the switch the same call takes listed suites, so the
    // switch, not the filters or another exclusion, is what leaves them out.
    expect(together.filter((file) => listed.includes(file)).length).toBeGreaterThan(0);
  });
});
