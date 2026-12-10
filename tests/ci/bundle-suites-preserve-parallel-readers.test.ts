// SPDX-License-Identifier: AGPL-3.0-only
// Run the real bundle-building suites beside CQ-11 in a private checkout.
// A reader checks the shared bundle throughout their builds and cleanup.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve as resolvePath } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readStamp } from '../../apps/web/build-stamp.ts';

const root = resolvePath(import.meta.dirname, '../..');
const scratch = mkdtempSync(join(tmpdir(), 'bundle-readers-'));
const tree = join(scratch, 'tree');
const dist = join(tree, 'apps/web/dist');
const readers = [
  'tests/ci/test-only-cookie-issuer-caught.test.ts',
  'tests/ci/test-only-journey-credentials-caught.test.ts',
  'tests/ci/test-only-jwks-value-caught.test.ts',
  'tests/ci/test-only-session-credentials-caught.test.ts',
];
const parallelSuites = [
  'tests/ci/no-fallback-in-bundle.test.ts',
  'tests/browser/built-page-refuses-planted-scripts.test.ts',
  'tests/commands/cq-11.test.ts',
  ...readers,
];

beforeAll(() => {
  const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', root, tree]);
  execFileSync('git', ['-C', tree, 'checkout', '-q', '--detach', head]);
  for (const args of [
    ['pnpm', 'install', '--offline', '--frozen-lockfile', '--ignore-scripts'],
    ['pnpm', 'build'],
  ]) {
    const run = spawnSync('corepack', args, { cwd: tree, encoding: 'utf8', timeout: 120_000 });
    expect(run.status, run.stdout + run.stderr).toBe(0);
  }
}, 240_000);

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function snapshot(): string[] {
  return readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const { ino, mtimeMs, size } = statSync(path);
      return `${relative(dist, path)} ${ino} ${mtimeMs} ${size}`;
    })
    .toSorted();
}

async function runSuites(stamp: string, files: readonly string[] = parallelSuites): Promise<void> {
  const child = spawn(
    'corepack',
    ['pnpm', 'exec', 'vitest', 'run', '--maxWorkers=2', '--testTimeout=30000', ...files],
    {
      cwd: tree,
      env: {
        ...process.env,
        CHECK_WEB_BUILD: stamp,
        BROWSER_PROOFS: '1',
        DATABASE_URL: '',
        DATABASE_ADMIN_URL: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 360_000,
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    output += String(chunk);
  });
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  expect(status, output).toBe(0);
}

it.each(['', 'another-build'])(
  'bundle suites preserve concurrent readers when CHECK_WEB_BUILD is "%s"',
  async (stamp) => {
    const before = snapshot();
    const theme = join(dist, 'theme-before-paint.js');
    const bytes = readFileSync(theme);
    let unreadable = false;
    const reader = setInterval(() => {
      try {
        if (!readFileSync(theme).equals(bytes)) unreadable = true;
      } catch {
        unreadable = true;
      }
    }, 5);
    try {
      await runSuites(stamp);
      expect(
        unreadable,
        'the shared theme script disappeared or changed during the parallel run',
      ).toBe(false);
      expect(snapshot(), 'a suite rebuilt the shared bundle under its readers').toEqual(before);
    } finally {
      clearInterval(reader);
    }
  },
  420_000,
);

it('bundle suites preserve the exact checked build while preparing private copies', async () => {
  const stamp = readStamp(dist);
  if (stamp === undefined) throw new Error('the shared test build has no stamp');
  const before = snapshot();
  await runSuites(stamp);
  expect(snapshot(), 'a suite rewrote the matching checked bundle').toEqual(before);
}, 420_000);

it.each(readers)(
  '%s passes alone without a shared build',
  async (file) => {
    rmSync(dist, { recursive: true, force: true });
    await runSuites('', [file]);
    expect(existsSync(dist), 'a standalone reader created shared build output').toBe(false);
  },
  240_000,
);

it('bundle suites pass together without a shared build', async () => {
  rmSync(dist, { recursive: true, force: true });
  await runSuites('');
  expect(existsSync(dist), 'a parallel suite created shared build output').toBe(false);
}, 420_000);
