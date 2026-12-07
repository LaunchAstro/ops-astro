// SPDX-License-Identifier: AGPL-3.0-only

import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { unpackHead } from '../support/head-archive.ts';

it('docs history checks skip in a source export', () => {
  const root = join(import.meta.dirname, '../..');
  const exported = unpackHead(root, 'cq10-history-export-');
  try {
    const run = spawnSync(
      'corepack',
      [
        'pnpm',
        'exec',
        'vitest',
        'run',
        '--root',
        exported,
        'tests/docs/source-comment-cases-kept.test.ts',
        'tests/docs/authority-proofs-and-history-docs.test.ts',
      ],
      { cwd: root, encoding: 'utf8' },
    );
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  } finally {
    rmSync(exported, { recursive: true, force: true });
  }
  // git archive, tar and a nested vitest run outlast the 5 s default on a loaded CI runner.
}, 60_000);
