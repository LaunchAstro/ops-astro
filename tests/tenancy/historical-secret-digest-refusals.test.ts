// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Historical secret migration rejects unexpected triggers and publications and rolls back errors and lock contention without copying unkeyed fingerprints.
import { afterEach, expect, it } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { migrateSecretDigests } from '../../scripts/ops/secret-digest-migration.ts';
import {
  CUTOFF,
  guards,
  keys,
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

test.each([
  'trigger',
  'publication',
  'disabled guard',
  'rule',
  'inheritance child',
  'inheritance parent',
  'partition',
] as const)('refuses an unexpected %s without changing rows', async (kind) => {
  const { db, owner } = await setup();
  if (kind === 'trigger')
    await db.admin.execute(
      'create trigger extra_evidence before update on operations for each row execute function public.refuse_append_only()',
    );
  if (kind === 'rule')
    await db.admin.execute(
      'create rule extra_copy as on update to operations do also notify secret_digest_fixture',
    );
  if (kind === 'publication')
    await db.admin.execute('create publication secret_digest_copy for table public.operations');
  if (kind === 'disabled guard')
    await db.admin.execute('alter table public.operations disable trigger operations_append_only');
  if (kind === 'inheritance child')
    await db.admin.execute(`create table public.ops_parent (like public.operations);
        alter table public.operations inherit public.ops_parent`);
  if (kind === 'inheritance parent')
    await db.admin.execute('create table public.ops_child () inherits (public.operations)');
  if (kind === 'partition')
    await db.admin.execute(`create table public.ops_parent
        (like public.operations including constraints) partition by list (command);
        alter table public.ops_parent attach partition public.operations default`);
  const before = await snapshot(db);
  const initialGuards = await guards(db);
  await expect(migrateSecretDigests(owner, keys, CUTOFF)).rejects.toThrow(
    'SECRET_DIGEST_MIGRATION_REFUSED',
  );
  expect(await snapshot(db)).toEqual(before);
  expect(await guards(db)).toEqual(initialGuards);
});

test('rolls back a mid-write error and sends no original digest as a parameter', async () => {
  const { db, owner, plain, keyed } = await setup();
  const before = await snapshot(db);
  const initialGuards = await guards(db);
  let updates = 0;
  const observed: string[] = [];
  const broken = {
    ...owner,
    transaction: ((run, options) =>
      owner.transaction(
        (execute) =>
          run(async <Row>(text: string, params?: readonly unknown[]): Promise<readonly Row[]> => {
            observed.push(text);
            expect(params?.some((value) => value === plain || value === keyed) ?? false).toBe(
              false,
            );
            const rows = await execute<Row>(text, params);
            if (text.startsWith('update public.operations') && ++updates === 1)
              throw new Error('synthetic interrupted run');
            return rows;
          }),
        options,
      )) as typeof owner.transaction,
  };
  await expect(migrateSecretDigests(broken, keys, CUTOFF)).rejects.toThrow(
    'SECRET_DIGEST_MIGRATION_REFUSED',
  );
  expect(updates).toBe(1);
  expect(observed[0]).toBe('set local log_parameter_max_length_on_error = 0');
  expect(
    observed.some((sql) => /\b(?:audit_events|custody_secrets|secret_values)\b/iu.test(sql)),
  ).toBe(false);
  expect(await snapshot(db)).toEqual(before);
  expect(await guards(db)).toEqual(initialGuards);
});

test('refuses when a separate reader holds the table and leaves every byte unchanged', async () => {
  const { db, owner } = await setup();
  const before = await snapshot(db);
  const url = new URL(databaseUrlFromEnvironment() ?? '');
  url.pathname = `/${db.name}`;
  const held = connectAsAdmin(url.toString(), { source: 'harness' });
  try {
    await held.transaction(async (execute) => {
      await execute('select count(*) from public.operations');
      await expect(migrateSecretDigests(owner, keys, CUTOFF)).rejects.toThrow(
        'SECRET_DIGEST_MIGRATION_REFUSED',
      );
    });
    expect(await snapshot(db)).toEqual(before);
  } finally {
    await held.close();
  }
}, 15_000);
