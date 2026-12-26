// SPDX-License-Identifier: AGPL-3.0-only
//
// The one way an operator's script keeps a secret in a file (`keep`): its
// owner's alone before the text goes in, and the file at that path, never what
// a link there points at (#449, #3247).

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { keep } from '../../scripts/ops/owner-only-file.ts';
import { traceTarget } from '../runtime/trace-target-stub.fixture.ts';

const SECRET = 'made-up-secret';
const modeOf = (file: string): number => statSync(file).mode & 0o777;

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), 'owner-only-'));
  onTestFinished(() => rmSync(made, { recursive: true, force: true }));
  return made;
}

it('makes a new file its owner’s alone', () => {
  const file = join(folder(), 'new');
  keep(file, SECRET);
  expect([readFileSync(file, 'utf8'), modeOf(file)]).toEqual([SECRET, 0o600]);
});

it('narrows and empties a longer file others could read', () => {
  const file = join(folder(), 'old');
  writeFileSync(file, 'x'.repeat(200));
  chmodSync(file, 0o644);
  keep(file, SECRET);
  expect([readFileSync(file, 'utf8'), modeOf(file)]).toEqual([SECRET, 0o600]);
});

it('refuses a link, and leaves what it points at as it was', () => {
  const at = folder();
  const target = join(at, 'target');
  writeFileSync(target, 'theirs');
  chmodSync(target, 0o644);
  symlinkSync(target, join(at, 'link'));
  for (const flags of ['w', 'wx'] as const) {
    expect(() => keep(join(at, 'link'), SECRET, flags)).toThrow();
  }
  expect([readFileSync(target, 'utf8'), modeOf(target)]).toEqual(['theirs', 0o644]);
});

it('refuses a link to nothing, and makes nothing there', () => {
  const at = folder();
  symlinkSync(join(at, 'nothing'), join(at, 'link'));
  expect(() => keep(join(at, 'link'), SECRET)).toThrow(/remove it first/u);
  expect(existsSync(join(at, 'nothing'))).toBe(false);
});

it('refuses a pipe rather than waiting for its reader', () => {
  const file = join(folder(), 'pipe');
  execFileSync('mkfifo', [file]);
  // In a process of its own: a wait here would hold the whole run.
  const module = resolve(import.meta.dirname, '../../scripts/ops/owner-only-file.ts');
  const script = `import { keep } from ${JSON.stringify(module)}; keep(process.argv[1], 'text');`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script, file], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  expect(run.signal).toBeNull();
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('remove it first');
});

it('still refuses a file already there when asked for a new one', () => {
  const file = join(folder(), 'kept');
  writeFileSync(file, 'first');
  expect(() => keep(file, SECRET, 'wx')).toThrow(/EEXIST/u);
  expect(readFileSync(file, 'utf8')).toBe('first');
});

it('the trace target keeps no secrets through a link at its settings file', () => {
  const target = traceTarget();
  onTestFinished(() => target.remove());
  const elsewhere = join(folder(), 'elsewhere');
  writeFileSync(elsewhere, 'theirs');
  mkdirSync(dirname(target.settingsFile), { recursive: true });
  symlinkSync(elsewhere, target.settingsFile);
  expect(() => target.run(['up', '3910'])).toThrow(/remove it first/u);
  expect(readFileSync(elsewhere, 'utf8')).toBe('theirs');
  expect(lstatSync(target.settingsFile).isSymbolicLink()).toBe(true);
});
