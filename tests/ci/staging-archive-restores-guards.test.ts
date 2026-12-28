// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: its reason is in tests/db/suites-history.json
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { markMadeUp } from '../../scripts/ops/made-up-only.ts';
import { createApiFixture } from '../api/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { fixtureContainer, refuseWithoutFixtureContainer } from '../support/fixture-container.ts';

refuseWithoutFixtureContainer();

describe.skipIf(databaseUrlFromEnvironment() === undefined)('complete staging archive restore', () => {
  it('restores a guarded staging archive with its guard triggers intact', async () => {
    const fixture = await createApiFixture('guardarchive');
    const container = fixtureContainer();
    const target = `review_guard_${randomBytes(5).toString('hex')}`;
    const docker = (args: string[], input?: Buffer) =>
      spawnSync('docker', ['exec', ...(input ? ['-i'] : []), container, ...args], {
        input,
        maxBuffer: 16 * 1024 * 1024,
      });
    try {
      await markMadeUp(fixture.db.admin, [fixture.business]);
      const dumpModule = '../../scripts/ops/backup-dump.mjs';
      const { SCHEMAS: schemas } = await import(/* @vite-ignore */ dumpModule);
      const archive = docker([
        'pg_dump', '-U', 'postgres', '-d', fixture.db.name, '--format=custom',
        '--role=ops_astro_backup', ...schemas.map((schema: string) => `--schema=${schema}`),
      ]);
      expect(archive.status, 'the scheduled dump must succeed').toBe(0);
      expect(docker(['createdb', '-U', 'postgres', target]).status).toBe(0);
      expect(docker(['psql', '-U', 'postgres', '-d', target, '-c', 'drop schema public']).status).toBe(0);
      const restored = docker([
        'pg_restore', '-U', 'postgres', '-d', target, '--exit-on-error',
        '--single-transaction', '--no-owner', '--no-privileges',
      ], archive.stdout);
      expect(restored.status, 'the complete archive must restore without dropping guards').toBe(0);
    } finally {
      docker(['dropdb', '-U', 'postgres', '--if-exists', '--force', target]);
      await fixture.drop();
    }
  }, 120_000);
});
