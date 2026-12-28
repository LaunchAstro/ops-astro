// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Chat descriptions install without an indexed slot, upgrade existing businesses idempotently, and refuse a conflicting non-core field.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createGroupWorld, type GroupWorld } from '../api/c71-g-world.ts';

const migration = readMigrations('migrations').find((one) =>
  one.version.startsWith('20261214064300'),
);

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'chat description field migration',
  // eslint-disable-next-line max-lines-per-function -- one isolated world verifies fresh, upgraded and conflicting field ownership
  () => {
    let world: GroupWorld;
    beforeAll(async () => {
      world = await createGroupWorld('chat_about_migration');
    }, 180_000);
    afterAll(async () => {
      await world?.chat.harness.close();
    });
    const fields = async () =>
      await world.chat.harness.world.db.admin.execute<{ readonly id: string }>(
        `select f.id, f.slot, f.write_mode, f.visibility_class, f.origin
       from public.field_defs f join public.record_types t
       on t.business_id = f.business_id and t.id = f.record_type_id
      where t.business_id = $1 and t.key = 'team_conversation' and f.key = 'chat_about'`,
        [world.chat.harness.world.alpha],
      );
    const rerun = async () => {
      expect(migration).toBeDefined();
      for (const statement of migration?.statements ?? []) {
        // eslint-disable-next-line no-await-in-loop -- migration statements execute in their declared order
        await world.chat.harness.world.db.admin.execute(statement);
      }
    };
    it('installs a slotless system field, upgrades an installed business and is stable on rerun', async () => {
      const fresh = await fields();
      expect(fresh).toEqual([
        expect.objectContaining({
          slot: null,
          write_mode: 'system',
          visibility_class: 'internal',
          origin: 'core',
        }),
      ]);
      await world.chat.harness.world.db.admin.execute(
        'delete from public.field_defs where id = $1',
        [fresh[0]?.id],
      );
      await rerun();
      const upgraded = await fields();
      expect(upgraded).toEqual([
        expect.objectContaining({
          slot: null,
          write_mode: 'system',
          visibility_class: 'internal',
          origin: 'core',
        }),
      ]);
      await rerun();
      expect(await fields()).toEqual(upgraded);
    });
    it('refuses a pre-existing non-core field instead of claiming it', async () => {
      const before = await fields();
      await world.chat.harness.world.db.admin.execute(
        `with removed as (delete from public.field_defs where id = $1 returning *)
         insert into public.field_defs
           (business_id, id, record_type_id, key, label, value_type, slot, write_mode, origin)
         select business_id, gen_random_uuid(), record_type_id, key, label, value_type,
                slot, write_mode, 'preset' from removed`,
        [before[0]?.id],
      );
      await expect(rerun()).rejects.toThrow('chat_about is already owned by a non-core field');
      expect(await fields()).toEqual([expect.objectContaining({ origin: 'preset' })]);
    });
  },
);
