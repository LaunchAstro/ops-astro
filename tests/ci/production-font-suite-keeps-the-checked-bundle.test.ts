// SPDX-License-Identifier: AGPL-3.0-only
//
// Under `pnpm check` other test workers copy apps/web/dist while the
// production-font suite runs. Handed the stamp of the bundle the check built
// (CHECK_WEB_BUILD), that suite must leave the bundle as it found it: a
// rebuild empties the directory under the readers. Build and read a private
// checkout's bundle so this test cannot remove a shared reader's files itself.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readStamp } from '../../apps/web/build-stamp.ts';
import { needsBuild } from './web-bundle-build.ts';

const ROOT = resolve(import.meta.dirname, '../..');
let tree = '';
let scratch = '';
let dist = '';

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'production-font-checkout-'));
  tree = join(scratch, 'tree');
  const head = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', ROOT, tree]);
  execFileSync('git', ['-C', tree, 'checkout', '-q', '--detach', head]);
  const installed = spawnSync(
    'corepack',
    ['pnpm', 'install', '--offline', '--frozen-lockfile', '--ignore-scripts'],
    { cwd: tree, encoding: 'utf8', timeout: 120_000 },
  );
  expect(installed.status, installed.stdout + installed.stderr).toBe(0);
  dist = join(tree, 'apps/web/dist');
}, 120_000);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

/** Every file in `dir` with its inode, modification time and size: a rebuild changes them all. */
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const { ino, mtimeMs, size } = statSync(path);
      return `${relative(dir, path)} ${ino} ${mtimeMs} ${size}`;
    })
    .toSorted();
}

it('the production-font suite preserves the bundle already built for concurrent readers', () => {
  if (needsBuild(dist, process.env['CHECK_WEB_BUILD'])) {
    const built = spawnSync('corepack', ['pnpm', 'build'], {
      cwd: tree,
      encoding: 'utf8',
      timeout: 120_000,
    });
    expect(built.status, built.stdout + built.stderr).toBe(0);
  }
  const stamp = readStamp(dist);
  expect(stamp).toBeDefined();
  expect(needsBuild(dist, stamp)).toBe(false);

  // A reader can hold any existing file when the test workers start.
  const before = snapshot(dist);
  expect(before.length).toBeGreaterThan(0);
  const font = spawnSync(
    'corepack',
    [
      'pnpm',
      'exec',
      'vitest',
      'run',
      '--maxWorkers=2',
      'tests/surfaces/fonts-forward-pair-and-production-woff2.test.ts',
    ],
    {
      cwd: tree,
      env: { ...process.env, CHECK_WEB_BUILD: stamp, DATABASE_URL: '', DATABASE_ADMIN_URL: '' },
      encoding: 'utf8',
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  expect(font.status, font.stdout + font.stderr).toBe(0);
  expect(
    snapshot(dist),
    'the real production-font suite rewrote apps/web/dist despite CHECK_WEB_BUILD; other workers can read or copy it during that rebuild',
  ).toEqual(before);
}, 300_000);
