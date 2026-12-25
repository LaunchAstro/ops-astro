// SPDX-License-Identifier: AGPL-3.0-only
//
// The sandbox at app.opsastro.com was retired on 22 Dec 2026. A line that still
// names it is refused with exit 2, sends nothing, and names production instead.
// That production still works is proved by every other preset test.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run, standIn, type Seen } from './preset-stand-in.ts';

let folder: string;
let seen: Seen[];
let env: Record<string, string>;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'cli-retired-sandbox-'));
  const stand = standIn();
  seen = stand.seen;
  vi.stubGlobal('fetch', stand.fetch);
  env = { OPS_ASTRO_TOKEN_FILE: join(folder, 'token'), OPS_ASTRO_BUSINESS: 'alpha' };
  writeFileSync(join(folder, 'token.sandbox'), 'sandbox-bearer\n', { mode: 0o600 });
  writeFileSync(join(folder, 'token.production'), 'production-bearer\n', { mode: 0o600 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(folder, { recursive: true, force: true });
});

const SELECTORS = [
  { name: '--env sandbox', argv: ['--env', 'sandbox'], env: {} },
  { name: '--env=sandbox', argv: ['--env=sandbox'], env: {} },
  { name: 'OPS_ASTRO_ENV=sandbox', argv: [], env: { OPS_ASTRO_ENV: 'sandbox' } },
] as const;

describe('the retired sandbox preset', () => {
  SELECTORS.forEach((selector) => {
    it(`${selector.name}: exit 2, says retired, names production, sends nothing`, async () => {
      const refused = await run(['person.list', ...selector.argv], { ...env, ...selector.env });
      expect(refused.code).toBe(2);
      expect(refused.err).toContain('sandbox was retired');
      expect(refused.err).toContain('--env production (https://ops.agencyastro.com)');
      expect(refused.out).toBe('');
      expect(seen).toStrictEqual([]);
    });
  });
});
