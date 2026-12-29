// SPDX-License-Identifier: AGPL-3.0-only
//
// No test keeps a passing folder or file in a tree another test copies (#4092).

import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { makeScratchSuites, scratchSuitesEnv } from './scratch-suites.ts';

const root = resolve(import.meta.dirname, '../..');

/** Makes and removes a scratch folder until it is killed, noting that it has begun. */
const COMES_AND_GOES = `
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [helper, tree, begun] = process.argv.slice(2);
const { makeScratchSuites } = await import(helper);
for (let round = 0; ; round += 1) {
  const folder = makeScratchSuites(tree, 'passing');
  for (const name of ['a', 'b', 'c']) writeFileSync(join(folder, name), name);
  rmSync(folder, { recursive: true, force: true });
  if (round === 20) writeFileSync(begun, 'yes');
}
`;

/** Copies `tests` again and again, as source-mutant.ts does. */
const COPIES = `
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const [tree, out] = process.argv.slice(2);
for (let round = 0; round < 300; round += 1) {
  cpSync(join(tree, 'tests'), out, { recursive: true });
  rmSync(out, { recursive: true, force: true });
}
console.log('copied 300 times');
`;

it('a tree copies whole, again and again, beside a scratch folder that comes and goes', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'scratch-suites-'));
  const tree = join(scratch, 'tree');
  for (const area of ['api', 'ci', 'db', 'web']) {
    mkdirSync(join(tree, 'tests', area), { recursive: true });
    for (const name of ['one', 'two', 'three']) writeFileSync(join(tree, 'tests', area, name), '');
  }
  const churn = join(scratch, 'churn.mjs');
  const copy = join(scratch, 'copy.mjs');
  const begun = join(scratch, 'begun');
  writeFileSync(churn, COMES_AND_GOES);
  writeFileSync(copy, COPIES);
  const helper = join(import.meta.dirname, 'scratch-suites.ts');
  const beside = spawn(process.execPath, [churn, helper, tree, begun], { stdio: 'ignore' });
  const gone = once(beside, 'exit');
  try {
    await expect.poll(() => existsSync(begun), { timeout: 20_000 }).toBe(true);
    const run = spawnSync(process.execPath, [copy, tree, join(scratch, 'out')], {
      encoding: 'utf8',
      timeout: 40_000,
    });
    expect({ status: run.status, signal: run.signal }, run.stderr).toEqual({
      status: 0,
      signal: null,
    });
    expect(run.stdout).toContain('copied 300 times');
    // It came and went the whole time: a folder that had stopped would prove nothing.
    expect(beside.exitCode).toBe(null);
  } finally {
    beside.kill('SIGKILL');
    await gone;
    rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);

/** A temporary folder, or a file with a random name, made in one of this checkout's copied trees. */
const IN_A_COPIED_TREE = [
  /mkdtempSync\([^;]*?["'`](?:\.\/)?(?:tests|apps|packages|scripts|migrations)\//u,
  /\((?:root|ROOT|repo|REPO|repoRoot), ["'`](?:tests|apps|packages|scripts|migrations)\/[^"'`]*["'`], `[^`]*\$\{randomUUID/u,
];

it('knows a passing folder or file in a copied tree when it reads one', () => {
  const found = (line: string): boolean => IN_A_COPIED_TREE.some((shape) => shape.test(line));
  const area = ['tests', 'ci'].join('/');
  expect(found(`mkdtempSync(join(root, '${area}/tmp-report-'))`)).toBe(true);
  expect(found(`mkdtempSync(join(resolve('${area}'), 'tmp-'))`)).toBe(true);
  expect(found(`join(root, '${area}', \`guard-\${randomUUID()}.ts\`)`)).toBe(true);
  expect(found(`join(copy, '${area}', \`guard-\${randomUUID()}.ts\`)`)).toBe(false);
  expect(found("mkdtempSync(join(tmpdir(), 'report-'))")).toBe(false);
});

it('no test makes its passing folder or file in a tree another test copies', () => {
  const files = globSync('tests/**/*.{ts,tsx,mjs}', { cwd: root });
  expect(files.length).toBeGreaterThan(1000);
  const self = relative(root, import.meta.filename);
  expect(
    files.filter(
      (file) =>
        file !== self &&
        IN_A_COPIED_TREE.some((shape) => shape.test(readFileSync(join(root, file), 'utf8'))),
    ),
  ).toStrictEqual([]);
}, 30_000);

it('vitest collects a scratch suite only in the run that names its folder', () => {
  const folder = makeScratchSuites(root, 'collected');
  try {
    const suite = join(folder, 'planted.test.ts');
    writeFileSync(suite, "import { it } from 'vitest';\nit('is planted', () => {});\n");
    const collected = (env: Record<string, string>): string => {
      const run = spawnSync(
        process.execPath,
        [
          join(root, 'node_modules/vitest/vitest.mjs'),
          'list',
          '--filesOnly',
          relative(root, suite),
        ],
        { cwd: root, encoding: 'utf8', env: { ...process.env, SCRATCH_SUITES: '', ...env } },
      );
      return run.stdout;
    };
    expect(collected(scratchSuitesEnv(root, folder))).toContain(relative(root, suite));
    expect(collected({})).not.toContain('planted.test.ts');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 60_000);
