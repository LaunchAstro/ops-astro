// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

const scratch = mkdtempSync(join(tmpdir(), 'parity-workers-'));
beforeAll(() => {
  for (const directory of ['apps', 'packages', 'scripts'])
    cpSync(directory, join(scratch, directory), { recursive: true });
  symlinkSync(join(process.cwd(), 'node_modules'), join(scratch, 'node_modules'), 'dir');
}, 30_000);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it.each([
  'new Worker(new URL("../../../packages/unread-worker.mjs", import.meta.url));',
  'import Start from "../../../packages/unread-worker.mjs?sharedworker"; new Start();',
])(
  'fails the command-line check for %s',
  (source) => {
    writeFileSync(join(scratch, 'apps/web/src/unread-worker-entry.ts'), source);
    writeFileSync(join(scratch, 'packages/unread-worker.mjs'), 'fetch("/api/uncatalogued");');
    const result = spawnSync(process.execPath, ['scripts/command-parity.mjs', '--check'], {
      cwd: scratch,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain('unread-worker-entry.ts sends a request itself');
  },
  90_000,
);
