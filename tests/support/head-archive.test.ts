// SPDX-License-Identifier: AGPL-3.0-only
// #2575: a HEAD whose archive is larger than any pipe buffer the proofs used
// (50 MB and 64 MB) still unpacks whole, and a failed archive leaves nothing.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { unpackHead } from './head-archive.ts';

const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
}

function repository(): string {
  const root = mkdtempSync(join(tmpdir(), 'head-archive-repo-'));
  made.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'head-archive@example.invalid');
  git(root, 'config', 'user.name', 'head archive');
  git(root, 'config', 'commit.gpgsign', 'false');
  return root;
}

it('unpacks a HEAD whose archive is past 64 MB, with node_modules linked', () => {
  const root = repository();
  const size = 70 * 1024 * 1024;
  writeFileSync(join(root, 'large.bin'), Buffer.alloc(size, 1));
  writeFileSync(join(root, 'small.txt'), 'kept\n');
  git(root, 'add', 'large.bin', 'small.txt');
  git(root, 'commit', '-q', '-m', 'large');
  const copy = unpackHead(root, 'head-archive-copy-');
  made.push(copy);
  expect(statSync(join(copy, 'large.bin')).size).toBe(size);
  expect(statSync(join(copy, 'small.txt')).size).toBe(5);
  expect(readdirSync(copy).toSorted()).toEqual(['large.bin', 'node_modules', 'small.txt']);
}, 60_000);

it('throws and leaves no folder when HEAD has no commit', () => {
  const root = repository();
  const prefix = `head-archive-empty-${String(process.pid)}-`;
  expect(() => unpackHead(root, prefix)).toThrow(/git archive HEAD: status 128/u);
  expect(readdirSync(tmpdir()).filter((name) => name.startsWith(prefix))).toEqual([]);
  expect(existsSync(join(root, 'node_modules'))).toBe(false);
});
