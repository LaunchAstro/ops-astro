// SPDX-License-Identifier: AGPL-3.0-only
//
// The committed tree at HEAD, unpacked into a new temporary folder, for a
// proof that runs a nested vitest on a changed copy of the repository.
//
// The archive goes through a file, never a pipe buffer. The repository's
// archive passed 50 MB in December 2026, and a fixed `maxBuffer` then killed
// `git archive` with status null in every proof that copied it (#2575).

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Unpack `root`'s HEAD into a new folder named from `prefix` under the system
 * temp directory and link `root`'s `node_modules` into it. The caller removes
 * the folder. Throws, leaving nothing behind, when git or tar fails.
 */
export function unpackHead(root: string, prefix: string): string {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  const tar = `${folder}.tar`;
  try {
    const archive = spawnSync('git', ['archive', '--output', tar, 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    });
    if (archive.status !== 0) {
      throw new Error(`git archive HEAD: status ${String(archive.status)}: ${archive.stderr}`);
    }
    const unpacked = spawnSync('tar', ['-x', '-f', tar, '-C', folder], { encoding: 'utf8' });
    if (unpacked.status !== 0) {
      throw new Error(`tar -x: status ${String(unpacked.status)}: ${unpacked.stderr}`);
    }
    symlinkSync(join(root, 'node_modules'), join(folder, 'node_modules'));
    return folder;
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(tar, { force: true });
  }
}
