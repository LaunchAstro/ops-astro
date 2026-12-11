// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';

/** Each run is recorded (ORCH40's reset-gate ruling), no setting's value in it. */
export function recordedOnce(env: Record<string, string>): void {
  const record = readFileSync(
    join(env['OPS_ASTRO_DEPLOYMENTS'] ?? '', 'deployments.jsonl'),
    'utf8',
  );
  const lines = record.trim().split('\n');
  // A `started` line, proved before anything was emptied, then the done line (S34D).
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ action: 'staging reset', stage: 'started' });
  expect(JSON.parse(lines[1] ?? '{}')).toMatchObject({ action: 'staging reset' });
  for (const [name, value] of Object.entries(env))
    if (name !== 'OPS_ASTRO_DEPLOYMENTS') expect(record, name).not.toContain(value);
}
