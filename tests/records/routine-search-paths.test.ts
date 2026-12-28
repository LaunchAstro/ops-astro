// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: carriage admission and the shared immutable guard pin their search paths, and link conformance refuses any other guard configuration

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linkConformance } from '../../packages/core-records/src/records/link-conformance.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';

const serverUrl = databaseUrlFromEnvironment();
class Rollback extends Error {}

// eslint-disable-next-line max-lines-per-function -- one migrated catalogue and its exact configuration cases
describe.skipIf(serverUrl === undefined)('routine search paths', () => {
  let db: FreshDatabase;
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'routine_paths', fromEmpty: true });
  }, 120_000);
  afterAll(async () => await db?.drop());

  it('pins carriage admission to pg_catalog while retaining its definer and row-security settings', async () => {
    const rows = await db.admin.execute(
      `select prosecdef, proconfig from pg_proc
        where oid = 'public.ops_carry_may_join(text)'::regprocedure`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toStrictEqual({
      prosecdef: true,
      proconfig: ['search_path=pg_catalog', 'row_security=off'],
    });
  });

  it('pins the immutable-column guard without changing its invoker authority', async () => {
    const rows = await db.admin.execute(
      `select prosecdef, proconfig from pg_proc
        where oid = 'public.refuse_immutable_columns()'::regprocedure`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toStrictEqual({
      prosecdef: false,
      proconfig: ['search_path=pg_catalog, public'],
    });
  });

  it('counts the immutable guard with exactly its pinned configuration', async () => {
    expect(await linkConformance(db.admin.execute)).toStrictEqual([]);
    await db.admin.transaction(async (execute) => {
      await execute(
        'alter function public.refuse_immutable_columns() set search_path = pg_catalog, public',
      );
      expect(await linkConformance(execute)).toStrictEqual([]);
    });
  });

  it.each([
    'reset all',
    'set search_path = public, pg_catalog',
    'set search_path = pg_catalog',
    'set row_security = off',
  ])('refuses an immutable guard with an unexpected configuration: %s', async (change) => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(`alter function public.refuse_immutable_columns() ${change}`);
        const findings = await linkConformance(execute);
        expect(findings.map((finding) => finding.object)).toContain(
          'record_links.record_links_immutable',
        );
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });

  it('does not accept the immutable guard configuration for the ended-link guard', async () => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(
          'alter function public.record_links_ended_is_final() set search_path = pg_catalog, public',
        );
        expect((await linkConformance(execute)).map((finding) => finding.object)).toContain(
          'record_links.record_links_ended_is_final',
        );
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  });
});
