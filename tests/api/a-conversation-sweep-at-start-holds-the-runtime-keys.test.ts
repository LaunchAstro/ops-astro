// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startProcess } from '../automations/process-firing.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { sweeperWorld, type SweeperWorld } from './r7-sweeper-fixture.ts';

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'conversation sweep at process start',
  () => {
    let world: SweeperWorld;
    beforeAll(async () => {
      world = await sweeperWorld('processconversation');
    }, 180_000);
    afterAll(async () => {
      await world?.w.drop();
    });

    it('writes a quiet conversation wrap-up in a fresh process with no inherited key scope', async () => {
      const id = await world.dueInAlpha('Made-up quiet conversation');
      const api = await startProcess({ db: world.w.fixture.db });
      try {
        await expect.poll(() => world.wrapUps(id), { timeout: 10_000 }).toBe(1);
        const rows = await world.w.fixture.db.admin.execute<{ payload_digest: string }>(
          `select payload_digest from public.audit_events
         where business_id = $1 and subject_record_id = $2 and command = 'conversation.wrap_up'`,
          [world.alpha, id],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]?.payload_digest).toMatch(/^[0-9a-f]{64}$/u);
        expect(rows[0]?.payload_digest).not.toBe('0'.repeat(64));
        expect(api.output).not.toContain('conversation sweep:');
      } finally {
        await api.stop();
      }
      expect(api.code).toBe(0);
    });
  },
);
