// SPDX-License-Identifier: AGPL-3.0-only
//
// Two seeds, each a process of its own, recover the key file an interrupted run
// left empty (#1407). Each is paused just before its second look at a key file;
// the first is let finish, then the second. Both must exit 0 holding the key
// the file ends with. The seed's `ensureGateKey` is read out of the script, as
// `seed-gate-key-kept-by-the-first-seed.test.ts` reads it.

import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { readEnvFile } from '../../packages/core-records/src/env-file.ts';

const ROOT = join(import.meta.dirname, '../..');
const SEED = readFileSync(join(ROOT, 'scripts/local-seed.mjs'), 'utf8');
const SOURCE = /^function ensureGateKey\(\) \{\n[\s\S]*?\n\}\n/mu.exec(SEED)?.[0] ?? '';

/** One seed: it prints the digest of the key it ends with, never the key. */
const worker = (folder: string): string => `
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import { readEnvFile } from ${JSON.stringify(join(ROOT, 'packages/core-records/src/env-file.ts'))};
const folder = ${JSON.stringify(folder)};
const role = process.argv[2];
let reads = 0;
const read = (file, options) => {
  if (++reads === 2) {
    fs.writeFileSync(folder + '/' + role + '.paused', '');
    const until = Date.now() + 10_000;
    while (!fs.existsSync(folder + '/' + role + '.resume')) {
      if (Date.now() > until) throw new Error('the seed was never resumed');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  return readEnvFile(file, options);
};
const scope = { ...fs, ...crypto, gateFile: folder + '/gate.env', readEnvFile: read };
const names = Object.keys(scope).filter((name) => name !== 'default');
const seed = new Function(...names, ${JSON.stringify(`${SOURCE}\nreturn ensureGateKey;`)})(
  ...names.map((name) => scope[name]),
);
process.stdout.write(crypto.createHash('sha256').update(seed().secret).digest('hex'));
`;

interface Finished {
  readonly status: number | null;
  readonly digest: string;
  readonly error: string;
}

async function fileAt(path: string): Promise<void> {
  const until = Date.now() + 10_000;
  while (!existsSync(path)) {
    if (Date.now() > until) throw new Error('the seed did not reach its second look');
    // eslint-disable-next-line no-await-in-loop -- one look after another
    await sleep(10);
  }
}

it('two seed processes recovering an empty key file both finish with the key it keeps', async () => {
  expect(SOURCE).not.toBe('');
  const folder = mkdtempSync(join(tmpdir(), 'seed-gate-key-'));
  const children: ChildProcess[] = [];
  const start = (role: string): Promise<Finished> => {
    const child = spawn(process.execPath, [join(folder, 'seed.mjs'), role], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    return new Promise((resolve, reject) => {
      let digest = '';
      let error = '';
      child.stdout.on('data', (bytes: Buffer) => (digest += bytes.toString()));
      child.stderr.on('data', (bytes: Buffer) => (error += bytes.toString()));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, digest, error }));
    });
  };
  try {
    writeFileSync(join(folder, 'gate.env'), '');
    writeFileSync(join(folder, 'seed.mjs'), worker(folder));
    const first = start('first');
    await fileAt(join(folder, 'first.paused'));
    const second = start('second');
    await fileAt(join(folder, 'second.paused'));
    writeFileSync(join(folder, 'first.resume'), '');
    const one = await first;
    writeFileSync(join(folder, 'second.resume'), '');
    const two = await second;

    expect([one.status, two.status], one.error + two.error).toEqual([0, 0]);
    const kept = readEnvFile(join(folder, 'gate.env'))['GATE_SIGNING_SECRET'] ?? '';
    expect(kept).not.toBe('');
    const digest = createHash('sha256').update(kept).digest('hex');
    expect([one.digest, two.digest]).toEqual([digest, digest]);
  } finally {
    for (const child of children) child.kill();
    rmSync(folder, { recursive: true, force: true });
  }
}, 30_000);
