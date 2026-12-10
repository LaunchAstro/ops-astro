// SPDX-License-Identifier: AGPL-3.0-only
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { traceTarget } from './trace-target-stub.fixture.ts';

const target = traceTarget();
afterAll(() => target.remove());

it('up makes an existing settings file owner-only before keeping generated secrets', () => {
  mkdirSync(dirname(target.settingsFile), { recursive: true });
  writeFileSync(target.settingsFile, 'stale\n', { mode: 0o644 });
  expect(statSync(target.settingsFile).mode & 0o777).toBe(0o644);
  target.run(['up', '3910']);
  expect(statSync(target.settingsFile).mode & 0o777).toBe(0o600);
});
