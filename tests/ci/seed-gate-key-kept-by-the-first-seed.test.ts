// SPDX-License-Identifier: AGPL-3.0-only
//
// The seed's decision signing key is generated once and read back. Two first
// seeds that both find no key must still end holding one: a second seed that
// overwrote the first's would leave every decision the API signed under the
// first key unverifiable after a restart. The seed script runs end to end only
// against a database, so its own `ensureGateKey` is read out of the file and run
// here against a real folder, with the first seed paused right after its read
// while the second runs whole. The same holds when both recover a key file an
// interrupted run left empty (#1407).

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readEnvFile } from '../../packages/core-records/src/env-file.ts';

type GateKey = { id: string; secret: string; fresh: boolean };

const SEED = readFileSync(join(import.meta.dirname, '../../scripts/local-seed.mjs'), 'utf8');
const SOURCE = /^function ensureGateKey\(\) \{\n[\s\S]*?\n\}\n/mu.exec(SEED)?.[0] ?? '';

/** The seed's own function, over `gateFile` and the reader given. */
function ensureGateKey(gateFile: string, read: typeof readEnvFile): () => GateKey {
  const scope = { ...fs, ...crypto, gateFile, readEnvFile: read };
  const names = Object.keys(scope).filter((name) => name !== 'default');
  const values = names.map((name) => scope[name as keyof typeof scope]);
  return new Function(...names, `${SOURCE}\nreturn ensureGateKey;`)(...values) as () => GateKey;
}

it('two first seeds at once keep the one decision signing key the first wrote', () => {
  expect(SOURCE).not.toBe('');
  const folder = mkdtempSync(join(tmpdir(), 'seed-gate-key-'));
  try {
    const file = join(folder, 'gate.env');
    let second: GateKey | undefined;
    let reads = 0;
    const pausedAfterRead: typeof readEnvFile = (path, options) => {
      const held = readEnvFile(path, options);
      if (++reads === 1) second = ensureGateKey(file, readEnvFile)();
      return held;
    };
    const first = ensureGateKey(file, pausedAfterRead)();

    const kept = readEnvFile(file)['GATE_SIGNING_SECRET'];
    expect(second?.secret).toBe(kept);
    expect(first.secret).toBe(kept);
    expect(first.id).toBe(second?.id);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('two seeds recovering an empty key file at once keep one decision signing key', () => {
  const folder = mkdtempSync(join(tmpdir(), 'seed-gate-key-'));
  try {
    const file = join(folder, 'gate.env');
    writeFileSync(file, '');
    let second: GateKey | undefined;
    let reads = 0;
    // The first seed's second read is its last look at the file before it writes one.
    const pausedAfterRead: typeof readEnvFile = (path, options) => {
      const held = readEnvFile(path, options);
      if (++reads === 2) second = ensureGateKey(file, readEnvFile)();
      return held;
    };
    const first = ensureGateKey(file, pausedAfterRead)();

    const kept = readEnvFile(file)['GATE_SIGNING_SECRET'];
    expect(kept).toBeTypeOf('string');
    expect(second?.secret).toBe(kept);
    expect(first.secret).toBe(kept);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it('a recovery cut off after its claim is finished by the next seed with the claimed key', () => {
  const folder = mkdtempSync(join(tmpdir(), 'seed-gate-key-'));
  try {
    const file = join(folder, 'gate.env');
    writeFileSync(file, '');
    let reads = 0;
    const cutOff: typeof readEnvFile = (path, options) => {
      if (++reads === 2) throw new Error('cut off');
      return readEnvFile(path, options);
    };
    expect(ensureGateKey(file, cutOff)).toThrow('cut off');
    const claimed = readEnvFile(`${file}.recover`)['GATE_SIGNING_SECRET'];
    expect(claimed).toBeTypeOf('string');

    expect(ensureGateKey(file, readEnvFile)().secret).toBe(claimed);
    expect(readEnvFile(file)['GATE_SIGNING_SECRET']).toBe(claimed);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
