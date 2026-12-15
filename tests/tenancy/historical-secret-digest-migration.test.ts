// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';
import { migrateSecretDigests } from '../../scripts/ops/secret-digest-migration.ts';
import { storedDigestMatches } from '../../packages/core-commands/src/commands/payload.ts';
import {
  asRole,
  CUTOFF,
  guards,
  keys,
  request,
  snapshot,
  world,
  type World,
} from './historical-secret-digest-world.ts';
const test = it.skipIf(databaseUrlFromEnvironment() === undefined);

let w: World | undefined;
afterEach(async () => {
  await w?.db.drop();
  w = undefined;
});

async function setup() {
  w = await world();
  return w;
}

test('uses a non-superuser owner, changes only eligible digests and leaves audit bytes intact', async () => {
  const { db, owner, first, plain } = await setup();
  const before = await snapshot(db);
  const initialGuards = await guards(db);
  const audit = await db.admin.execute('select to_jsonb(a) as row from audit_events a order by id');
  await owner.transaction(async (execute) => {
    const [role] = await execute<{
      readonly rolsuper: boolean;
      readonly rolbypassrls: boolean;
    }>('select rolsuper,rolbypassrls from pg_roles where rolname=current_user');
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  });
  const receipt = await migrateSecretDigests(owner, keys, CUTOFF);
  expect(receipt.rewritten).toBe(4);
  expect(receipt.businesses.map((b) => b.rewritten)).toEqual([2, 2]);
  expect(JSON.stringify(receipt).includes(plain)).toBe(false);
  const rows = await db.admin.execute<{
    readonly business_id: string;
    readonly actor_id: string;
    readonly payload_digest: string;
  }>(
    "select business_id,actor_id,payload_digest from operations where payload_digest like 'secret-digest-v1:%'",
  );
  expect(rows.length).toBe(4);
  const mine = rows.filter((r) => r.business_id === first.businessId);
  expect(mine.every((r) => storedDigestMatches(first, request, keys, r.payload_digest))).toBe(true);
  expect(new Set(rows.map((r) => r.payload_digest)).size).toBe(4);
  await assertOnlyDigestsChanged(db, before);
  expect(await guards(db)).toEqual(initialGuards);
  expect(
    await db.admin.execute('select to_jsonb(a) as row from audit_events a order by id'),
  ).toEqual(audit);
  const after = await snapshot(db);
  expect((await migrateSecretDigests(owner, keys, CUTOFF)).rewritten).toBe(0);
  expect(await snapshot(db)).toEqual(after);
});

test('refuses the application and a non-owner role before any change', async () => {
  const { db } = await setup();
  const before = await snapshot(db);
  await expect(migrateSecretDigests(asRole(db.admin, db.loginRole), keys, CUTOFF)).rejects.toThrow(
    'SECRET_DIGEST_MIGRATION_REFUSED',
  );
  // The former owner is no longer the table owner, despite its superuser role.
  await expect(migrateSecretDigests(db.admin, keys, CUTOFF)).rejects.toThrow(
    'SECRET_DIGEST_MIGRATION_REFUSED',
  );
  expect(await snapshot(db)).toEqual(before);
});

async function assertOnlyDigestsChanged(db: World['db'], before: readonly unknown[]) {
  const after = await snapshot(db);
  const prior = before as readonly { readonly row: Record<string, unknown> }[];
  expect(after.length).toBe(prior.length);
  for (const [i, item] of (after as typeof prior).entries()) {
    const original = prior[i]?.row;
    if (!original) throw new Error('fixture row lost');
    const { payload_digest: oldDigest, ...oldFacts } = original;
    const { payload_digest: newDigest, ...newFacts } = item.row;
    expect(newFacts).toEqual(oldFacts);
    const eligible =
      original['command'] === 'secret.set' &&
      Date.parse(String(original['created_at'])) <= Date.parse(CUTOFF) &&
      oldDigest !== '0'.repeat(64) &&
      !String(original['created_at']).includes('000001');
    expect(newDigest === oldDigest).toBe(!eligible);
  }
}

test('applies the real format migration as a non-superuser table owner', async () => {
  const { db, owner } = await setup();
  await db.admin.execute('alter table public.operations drop constraint operations_digest_shape');
  await db.admin.execute(
    "alter table public.operations add constraint operations_digest_shape check (payload_digest ~ '^[0-9a-f]{64}$')",
  );
  const migration = readMigrations('migrations').find((m) =>
    m.version.endsWith('_historical_secret_operation_digests'),
  );
  if (!migration) throw new Error('format migration missing');
  await owner.transaction(async (execute) => {
    for (const statement of migration.statements) {
      // eslint-disable-next-line no-await-in-loop -- migration statements apply in order
      await execute(statement);
    }
  });
  expect((await migrateSecretDigests(owner, keys, CUTOFF)).rewritten).toBe(4);
});

test('pauses the live publisher during maintenance and restores its enabled state', async () => {
  const { db, owner } = await setup();
  const initialGuards = await guards(db);
  // If maintenance fires the publisher, it fails before this receipt can be returned.
  await db.admin.execute(`create or replace function public.live_screen_changed()
    returns trigger language plpgsql as $$ begin
      raise exception 'publisher must not run during digest maintenance';
    end $$`);
  expect((await migrateSecretDigests(owner, keys, CUTOFF)).rewritten).toBe(4);
  expect(await guards(db)).toEqual(initialGuards);
});

test.each([
  'alter table public.operations enable always trigger operations_live_screen',
  `drop trigger operations_live_screen on public.operations;
   create trigger operations_live_screen after insert or update or delete on public.operations
   for each row execute function public.live_screen_changed('domain:operations')`,
  `create trigger unreviewed_publisher after update on public.operations
   for each row execute function public.live_screen_changed('correction-operation')`,
])('refuses an altered or additional publisher before changing digests: %s', async (sql) => {
  const { db, owner } = await setup();
  const before = await snapshot(db);
  await db.admin.execute(sql);
  const initialGuards = await guards(db);
  await expect(migrateSecretDigests(owner, keys, CUTOFF)).rejects.toThrow(
    'SECRET_DIGEST_MIGRATION_REFUSED',
  );
  expect(await snapshot(db)).toEqual(before);
  expect(await guards(db)).toEqual(initialGuards);
});

test('a rewrite failure rolls back digests, the paused publisher and both storage guards', async () => {
  const { db, owner } = await setup();
  const before = await snapshot(db);
  const initialGuards = await guards(db);
  const failing: typeof owner = {
    ...owner,
    transaction: (run, options) =>
      owner.transaction((execute) => {
        const intercepted: typeof execute = async <Row>(
          sql: string,
          values?: readonly unknown[],
        ) => {
          const result = await execute<Row>(sql, values);
          if (sql.startsWith('update public.operations'))
            throw new Error('maintenance interrupted');
          return result;
        };
        return run(intercepted);
      }, options),
  };
  await expect(migrateSecretDigests(failing, keys, CUTOFF)).rejects.toThrow(
    'SECRET_DIGEST_MIGRATION_REFUSED',
  );
  expect(await snapshot(db)).toEqual(before);
  expect(await guards(db)).toEqual(initialGuards);
});
