// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Privacy erasure of a client record (#2681): the runbook's record erasure, run as written on the application connection, completes on a client record with edited facts and takes its field history with it, touching no other record's; the application may only add and read field changes, never change or delete one; task.purge over aged trash never removes a client record or its history.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// #2681 (found by #2643's race attack, R3a2): the privacy runbook's record
// erasure (`docs/local/PRIVACY-RUNBOOK.md`, Erasure step 2), run as written on
// the application's connection, completes on a client record whose facts were
// edited. Its field history (`record_field_changes`, each edited fact's old
// and new value) goes with the record: those are the personal values the
// erasure is for (director's answer ORCH-2681-SHAPE). The history stays
// append-only for the application, and no command reaches a client record's
// delete. Every name and address is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  detailOf,
  harness,
  member,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { changesOf, freshClient, update } from './client-record-world.ts';

useClientsWorld();

const ok = { status: 200, code: 'ok' };

/** A fresh client of alpha's (or `key`'s) whose billing email was set, then changed. */
async function editedClient(
  prefix: string,
  token: string = harness.world.ada.token,
  key = 'alpha',
): Promise<string> {
  const client = await freshClient(prefix, token, key);
  const tag = randomUUID().slice(0, 8);
  expect(
    outcome(
      await update(
        client.id,
        client.revision,
        { billing_email: `a-${tag}@example.com` },
        { token, key },
      ),
    ),
  ).toEqual(ok);
  expect(
    outcome(
      await update(
        client.id,
        client.revision + 1,
        { billing_email: `b-${tag}@example.com` },
        { token, key },
      ),
    ),
  ).toEqual(ok);
  expect(await changesOf(client.id)).toHaveLength(2);
  return client.id;
}

/** A fresh client of alpha's that tia, granted that one client, edits once. */
async function editedByTia(prefix: string): Promise<string> {
  const { world } = harness;
  const client = await freshClient(prefix);
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await grantTo(tx, member(tia), 'write', { kind: 'party', id: client.id }, false, 'record');
  });
  expect(
    outcome(
      await update(
        client.id,
        client.revision,
        { billing_email: `t-${randomUUID().slice(0, 8)}@example.com` },
        { token: tiaToken },
      ),
    ),
  ).toEqual(ok);
  return client.id;
}

/** Every other record's field changes, counted by business and by the person's actor. */
const spreadOf = async (
  recordId: string,
): Promise<readonly { readonly business: string; readonly actor: string; readonly n: number }[]> =>
  await harness.world.db.admin.execute(
    `select business_id::text as business, actor_id::text as actor, count(*)::int as n
       from public.record_field_changes where record_id <> $1
      group by 1, 2 order by 1, 2`,
    [recordId],
  );

/** Every field change of every business but `recordId`'s, as one digest. */
const othersHistory = async (recordId: string): Promise<unknown> =>
  await harness.world.db.admin.execute(
    `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
       from public.record_field_changes t where t.record_id <> $1`,
    [recordId],
  );

const rowsOf = async (recordId: string): Promise<number> => {
  const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from public.records where id = $1',
    [recordId],
  );
  return Number(row?.n);
};

/** The error a statement on the application's connection for alpha raises. */
async function failure(statement: string, params: unknown[]): Promise<Record<string, unknown>> {
  const { world } = harness;
  try {
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await tx.query(statement, params);
    });
  } catch (error) {
    const { code, constraint_name: constraint } = error as Record<string, unknown>;
    return { code, constraint };
  }
  return { code: 'none' };
}

describe.skipIf(serverUrl === undefined)("a client record's erasure", () => {
  it('the runbook erasure, run as written on the application connection, completes on a client record with edited facts and takes its field history, and nothing else', async () => {
    const { world } = harness;
    const erased = await editedClient('Erased Clinic');
    // Another client of the business keeps its own history; so does a client
    // another person of the business edited, and a client of another business
    // edited by that business's own person.
    const kept = await editedClient('Kept Clinic');
    const tias = await editedByTia('Tia Kept Clinic');
    const bravos = await editedClient('Bravo Kept Clinic', world.bea.token, 'bravo');
    const before = await othersHistory(erased);
    const spread = await spreadOf(erased);
    const has = (business: unknown, actor: unknown): boolean =>
      spread.some(
        (row) => row.business === String(business) && row.actor === String(actor) && row.n > 0,
      );
    expect(has(world.alpha, world.ada.actorId), "ada's history in alpha").toBe(true);
    expect(has(world.alpha, tia.actorId), "another person's history in alpha").toBe(true);
    expect(has(world.bravo, world.bea.actorId), "another business's history").toBe(true);

    // Erasure step 2, a record, as the runbook gives it: lock the record, then
    // its unique values, its links (either end, ended ones included, through
    // delete_record_links: the application holds nothing on record_links),
    // then the record.
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      const steps: readonly (readonly [string, readonly unknown[]])[] = [
        [
          'select 1 from public.records where business_id = $1 and id = $2 for update',
          [world.alpha, erased],
        ],
        [
          'delete from public.record_unique_values where business_id = $1 and record_id = $2',
          [world.alpha, erased],
        ],
        ['select public.delete_record_links($1::uuid[])', [[erased]]],
        ['delete from public.records where business_id = $1 and id = $2', [world.alpha, erased]],
      ];
      for (const [step, values] of steps) {
        // oxlint-disable-next-line no-await-in-loop
        await tx.query(step, values);
      }
    });

    expect(await rowsOf(erased)).toBe(0);
    expect(await changesOf(erased)).toEqual([]);
    expect(await othersHistory(erased)).toEqual(before);
    expect(await spreadOf(erased)).toEqual(spread);
    expect(await changesOf(kept)).toHaveLength(2);
    expect(await changesOf(tias)).toHaveLength(1);
    expect(await changesOf(bravos)).toHaveLength(2);
  });

  it('the application connection may add and read a field change, never change or delete one', async () => {
    const recordId = await editedClient('Append Only Clinic');
    const before = await changesOf(recordId);
    expect(
      await failure(
        'delete from public.record_field_changes where business_id = $1 and record_id = $2',
        [harness.world.alpha, recordId],
      ),
    ).toEqual({ code: '42501', constraint: undefined });
    expect(
      await failure(
        `update public.record_field_changes set new_value = '"x@example.com"'::jsonb
          where business_id = $1 and record_id = $2`,
        [harness.world.alpha, recordId],
      ),
    ).toEqual({ code: '42501', constraint: undefined });
    expect(await changesOf(recordId)).toEqual(before);

    const [grants] = await harness.world.db.admin.execute<Record<string, boolean>>(
      `select has_table_privilege('ops_astro_app', 'public.record_field_changes', 'select') as s,
              has_table_privilege('ops_astro_app', 'public.record_field_changes', 'insert') as i,
              has_table_privilege('ops_astro_app', 'public.record_field_changes', 'update') as u,
              has_table_privilege('ops_astro_app', 'public.record_field_changes', 'delete') as d,
              has_table_privilege('ops_astro_app', 'public.record_field_changes', 'truncate') as t`,
    );
    expect(grants).toEqual({ s: true, i: true, u: false, d: false, t: false });
  });

  it('task.purge over aged trash purges a task and leaves a client record, even one marked trashed, with its field history', async () => {
    const { world } = harness;
    const recordId = await editedClient('Purge Proof Clinic');
    const history = await changesOf(recordId);
    const task = await harness.freshTask(`aged trash ${randomUUID()}`);
    expect(
      outcome(
        await harness.asPerson('task.trash', {
          recordId: task.id,
          expectedRevision: task.revision,
        }),
      ),
    ).toEqual(ok);
    // Both aged far past the window. No command trashes a client record; the
    // mark is set by hand so the purge has one to pass over.
    await world.db.admin.execute(
      `update public.records set deleted_at = now() - interval '400 days',
              trash_batch_id = coalesce(trash_batch_id, gen_random_uuid()),
              deleted_by_actor_id = coalesce(deleted_by_actor_id, $2::uuid)
        where id = any($1::uuid[])`,
      [[task.id, recordId], String(world.ada.actorId)],
    );
    try {
      const purged = await as('/task/purge', { operationId: randomUUID() });
      expect(outcome(purged)).toEqual(ok);
      expect(detailOf(purged)['purgedIds']).toContain(task.id);
      expect(detailOf(purged)['purgedIds']).not.toContain(recordId);
      expect(await rowsOf(task.id)).toBe(0);
      expect(await rowsOf(recordId)).toBe(1);
      expect(await changesOf(recordId)).toEqual(history);
    } finally {
      await world.db.admin.execute(
        `update public.records
            set deleted_at = null, trash_batch_id = null, deleted_by_actor_id = null
          where id = $1`,
        [recordId],
      );
    }
  });
});
