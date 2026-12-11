// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { unpackHead } from '../support/head-archive.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const CASE = 'a remapped login stops hearing the previous person';

function runMutated(path: string, before: string, after: string, passed = 1) {
  const snapshot = unpackHead(ROOT, 'ops-astro-rebind-mutation-');
  try {
    const file = join(snapshot, path);
    const source = readFileSync(file, 'utf8');
    expect(source.split(before).length).toBe(2);
    writeFileSync(file, source.replace(before, after));
    const run = spawnSync(process.execPath, [
      join(snapshot, 'node_modules/vitest/vitest.mjs'), 'run',
      'tests/api/inb1f-live-board.test.ts', '-t', CASE, '--fileParallelism=false',
    ], { cwd: snapshot, env: process.env, encoding: 'utf8', timeout: 30_000 });
    expect(run.stdout + run.stderr).toContain(`${String(passed)} passed`);
    return run.status;
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

it.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the remapped-board case goes red when rebind is ignored',
  () => {
    const result = runMutated('apps/api/live-board.ts',
      "if (personId === bound.personId) return 'same';", "return 'same';");
    expect(result).not.toBe(0);
  }, 40_000,
);

it.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the remapped-board case goes red when its inbox digest follows the previous person',
  () => {
    // The board's questions live in boardQuestions (live-watching.ts): its inbox
    // digest is mutated to keep asking about the first person the stream asked.
    const result = runMutated('apps/api/live-watching.ts',
      'const asked = async (personId: string): Promise<Run> => {\n' +
        '    const tasks = await mayReach(door, context, businessId, personId);\n' +
        '    const inbox = await mayShowInbox(door, context, businessId, personId);',
      'let first: string | undefined;\n' +
        '  const asked = async (personId: string): Promise<Run> => {\n' +
        '    const tasks = await mayReach(door, context, businessId, personId);\n' +
        '    const inbox = await mayShowInbox(door, context, businessId, (first ??= personId));');
    expect(result).not.toBe(0);
  }, 40_000,
);

it.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the remapped-board cases distinguish delayed resyncs from later changes',
  () => {
    const result = runMutated('apps/api/live-board.ts',
      "if (!stream.aborted) await stream.writeSSE({ event, data: '' });",
      "await new Promise((resolve) => setTimeout(resolve, 800));\n" +
        "  if (!stream.aborted) await stream.writeSSE({ event, data: '' });", 2);
    expect(result).toBe(0);
  }, 40_000,
);
