// SPDX-License-Identifier: AGPL-3.0-only
//
// Two made-up guard installs at once never leave the guard
// without the sign-in list. A refresh, an install given no list, must not
// install a list it read before another install wrote one, and an install
// that writes the list must not leave a moment a refresh could read it empty.
// Exercise a stale refresh, a completed inner install and every statement
// boundary of each install against the whole of the other.

import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from './staging-no-production-data.fixture.ts';
import {
  admitBeforeSignIns,
  guardMadeUp,
  markMadeUp,
  productionSigns,
  type OwnerQuery,
} from '../../scripts/ops/made-up-only.ts';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import { createEmptyDatabase } from '../support/fresh-database.ts';
import { ADMITTED, GUARD } from '../../scripts/ops/made-up-install.ts';

const LIST = ['ada@alpha.local'];
const FOREIGN_SIGN = 'it holds a sign-in that is not a made-up address';

/** Ask the installed guard about a real write, then roll back the probe and its ledger note. */
async function restricted(admin: AdminConnection): Promise<boolean> {
  return admin.transaction(async (execute) => {
    await execute('savepoint guard_probe');
    try {
      await execute('insert into auth.users (id, email) values ($1, $2)', [
        randomUUID(),
        `foreign-${randomUUID()}@company.local`,
      ]);
      return (await productionSigns({ execute })).includes(FOREIGN_SIGN);
    } finally {
      await execute('rollback to savepoint guard_probe');
    }
  });
}

/** An owner connection that runs `between(n)` after its nth statement. */
function stepping(admin: OwnerQuery, between: (n: number) => Promise<void>): OwnerQuery {
  let n = 0;
  return {
    async execute<Row>(sql: string, parameters?: readonly unknown[]) {
      const rows = await admin.execute<Row>(sql, parameters);
      n += 1;
      await between(n);
      return rows;
    },
  };
}

async function withAuthDatabase(
  part: string,
  body: (admin: AdminConnection, other: AdminConnection) => Promise<void>,
  marked = false,
): Promise<void> {
  const db = await createEmptyDatabase({ part });
  const url = new URL(serverUrl!);
  url.pathname = `/${db.name}`;
  const other = connectAsAdmin(url.toString(), { source: 'harness' });
  try {
    await db.admin.execute('create schema auth');
    await db.admin.execute('create table auth.users (id uuid primary key, email text)');
    if (marked) await markMadeUp(db.admin, []);
    await body(db.admin, other);
  } finally {
    await other.close();
    await db.drop();
  }
}

describe.skipIf(serverUrl === undefined)('made-up guard installs at once', () => {
  staleRefresh();
  overlappingInstall();
  refreshPauses();
  installPauses();
  failedReplacement();
  eventBinding();
  duplicateAddresses();
});

async function interruptReplacement(admin: AdminConnection): Promise<void> {
  await admin.execute(`create function ops_astro_made_up.interrupt_list() returns trigger
    language plpgsql as $$ begin raise exception 'list replacement interrupted'; end $$`);
  await admin.execute(`create trigger interrupt_list before delete on ${ADMITTED}
    for each row execute function ops_astro_made_up.interrupt_list()`);
  try {
    await expect(guardMadeUp(admin, ['mia@alpha.local'])).rejects.toThrow(
      'list replacement interrupted',
    );
  } finally {
    await admin.execute(`drop trigger interrupt_list on ${ADMITTED}`);
  }
}

function failedReplacement(): void {
  it('a failed list replacement leaves no partial list for the next refresh', async () => {
    await withAuthDatabase(
      'failedlist',
      async (admin) => {
        await guardMadeUp(admin, LIST);
        await interruptReplacement(admin);
        expect(await admin.execute(`select digest from ${ADMITTED} order by digest`)).toEqual([
          { digest: createHash('sha256').update(LIST[0]!).digest('hex') },
        ]);
        expect(await restricted(admin)).toBe(true);
        await guardMadeUp(admin);
        await admin.transaction(async (execute) => {
          await execute('savepoint replacement_probe');
          try {
            await execute('insert into auth.users (id, email) values ($1, $2)', [
              randomUUID(),
              'mia@alpha.local',
            ]);
            // Pending provenance alone is insufficient: the attempted address
            // must remain off the list after the failed replacement and refresh.
            expect(await productionSigns({ execute })).toContain(FOREIGN_SIGN);
          } finally {
            await execute('rollback to savepoint replacement_probe');
          }
        });
      },
      true,
    );
  }, 60_000);
}

function eventBinding(): void {
  it.each([
    {
      fault: 'function',
      fn: 'public.unrelated_watch()',
      event: 'ddl_command_end',
      tags: "'CREATE TABLE', 'ALTER TABLE'",
    },
    {
      fault: 'tags',
      fn: 'ops_astro_made_up.watch()',
      event: 'ddl_command_end',
      tags: "'ALTER TABLE'",
    },
    {
      fault: 'unrestricted tags',
      fn: 'ops_astro_made_up.watch()',
      event: 'ddl_command_end',
      tags: '',
    },
    {
      fault: 'event',
      fn: 'ops_astro_made_up.watch()',
      event: 'ddl_command_start',
      tags: "'CREATE TABLE', 'ALTER TABLE'",
    },
  ])(
    'an existing event trigger with the wrong $fault is refused',
    async ({ fn, event, tags }) => {
      await withAuthDatabase(
        'eventbinding',
        async (admin) => {
          await admin.execute(`create function public.unrelated_watch() returns event_trigger
          language plpgsql as $$ begin return; end $$`);
          await admin.execute(`drop event trigger ${GUARD}`);
          await admin.execute(`create event trigger ${GUARD} on ${event}
          ${tags === '' ? '' : `when tag in (${tags})`} execute function ${fn}`);
          // A start-event watch refuses before any DDL can reach the installer;
          // other malformed bindings must reach its explicit fail-closed check.
          await expect(guardMadeUp(admin)).rejects.toThrow(
            event === 'ddl_command_start' ? undefined : 'made-up-install:',
          );
        },
        true,
      );
    },
    60_000,
  );
}

function duplicateAddresses(): void {
  it('duplicate addresses differing only by case still install one restriction', async () => {
    await withAuthDatabase(
      'duplicatelist',
      async (admin) => {
        await expect(
          guardMadeUp(admin, ['Ada@alpha.local', 'ada@alpha.local']),
        ).resolves.toBeUndefined();
        expect(await admin.execute(`select digest from ${ADMITTED}`)).toHaveLength(1);
        expect(await restricted(admin)).toBe(true);
      },
      true,
    );
  }, 60_000);
}

function staleRefresh(): void {
  it('a refresh started without a list cannot erase a concurrently installed restriction', async () => {
    await withAuthDatabase(
      'staleempty',
      async (admin, other) => {
        // Staging or a reset may install the guard before local db:admit supplies a list.
        await guardMadeUp(admin, []);
        expect(await productionSigns(admin)).toEqual([]);
        expect(await restricted(admin)).toBe(false);
        let read!: () => void;
        let resume!: () => void;
        const readList = new Promise<void>((resolve) => {
          read = resolve;
        });
        const resumed = new Promise<void>((resolve) => {
          resume = resolve;
        });
        const stale: OwnerQuery = {
          async execute<Row>(sql: string, parameters?: readonly unknown[]) {
            const rows = await admin.execute<Row>(sql, parameters);
            if (sql.startsWith('create schema if not exists ops_astro_made_up')) {
              read();
              await resumed;
            }
            return rows;
          },
        };
        const refresh = guardMadeUp(stale);
        await readList;
        try {
          expect(await admitBeforeSignIns(other, true, LIST)).toEqual([]);
        } finally {
          resume();
        }
        await refresh;
        await admin.execute('insert into auth.users (id, email) values ($1, $2)', [
          randomUUID(),
          `shared-account.${randomUUID().slice(0, 8)}@company.local`,
        ]);
        expect(
          await productionSigns(admin),
          'foreign sign-in must remain refused after both installers complete',
        ).toContain(FOREIGN_SIGN);
      },
      true,
    );
  }, 600_000);
}

function overlappingInstall(): void {
  it('a list install overlapping a paused refresh completes and retains its restriction', async () => {
    await withAuthDatabase(
      'overlap',
      async (admin, other) => {
        await guardMadeUp(admin, []);
        expect(await productionSigns(admin)).toEqual([]);
        expect(await restricted(admin)).toBe(false);
        let overlapped = false;
        const paused: OwnerQuery = {
          async execute<Row>(sql: string, parameters?: readonly unknown[]) {
            const rows = await admin.execute<Row>(sql, parameters);
            if (!overlapped && sql.includes('event trigger')) {
              overlapped = true;
              expect(await admitBeforeSignIns(other, true, LIST)).toEqual([]);
            }
            return rows;
          },
        };
        // The inner list install runs wholly while the outer refresh is paused,
        // one of the schedules the pause-point sweeps below cover.
        await expect(guardMadeUp(paused)).resolves.toBeUndefined();
        expect(overlapped).toBe(true);
        await admin.execute('insert into auth.users values ($1, $2)', [
          randomUUID(),
          `shared-account.${randomUUID().slice(0, 8)}@company.local`,
        ]);
        expect(await productionSigns(admin)).toContain(FOREIGN_SIGN);
      },
      true,
    );
  }, 60_000);
}

function refreshPauses(): void {
  it('a whole list install at any pause in a refresh leaves the list installed', async () => {
    await withAuthDatabase(
      'refreshpause',
      async (admin, other) => {
        let steps = 0;
        await guardMadeUp(
          stepping(admin, (n) => {
            steps = n;
            return Promise.resolve();
          }),
        );
        const unlisted: number[] = [];
        for (let pause = 1; pause <= steps; pause += 1) {
          // oxlint-disable-next-line no-await-in-loop
          await guardMadeUp(admin, []);
          // oxlint-disable-next-line no-await-in-loop
          expect(await restricted(admin)).toBe(false);
          // oxlint-disable-next-line no-await-in-loop
          await guardMadeUp(
            stepping(admin, async (n) => {
              if (n === pause) await guardMadeUp(other, LIST);
            }),
          );
          // oxlint-disable-next-line no-await-in-loop
          if (!(await restricted(admin))) unlisted.push(pause);
        }
        expect(steps).toBeGreaterThan(5);
        expect(unlisted).toEqual([]);
      },
      true,
    );
  }, 600_000);
}

function installPauses(): void {
  it('a whole refresh at any pause in a list install leaves the list installed', async () => {
    await withAuthDatabase(
      'installpause',
      async (admin, other) => {
        let steps = 0;
        await guardMadeUp(
          stepping(admin, (n) => {
            steps = n;
            return Promise.resolve();
          }),
          LIST,
        );
        const unlisted: number[] = [];
        for (let pause = 1; pause <= steps; pause += 1) {
          // oxlint-disable-next-line no-await-in-loop
          await guardMadeUp(admin, []);
          // oxlint-disable-next-line no-await-in-loop
          expect(await restricted(admin)).toBe(false);
          // oxlint-disable-next-line no-await-in-loop
          await guardMadeUp(
            stepping(admin, async (n) => {
              if (n === pause) await guardMadeUp(other);
            }),
            LIST,
          );
          // oxlint-disable-next-line no-await-in-loop
          if (!(await restricted(admin))) unlisted.push(pause);
        }
        expect(steps).toBeGreaterThan(5);
        expect(unlisted).toEqual([]);
      },
      true,
    );
  }, 600_000);
}
