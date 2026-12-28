// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Agent provider bindings force tenant isolation, reject invalid identity relationships and deny runtime mutation.

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';

useClientsWorld();

const INSERT = `insert into public.agent_model_bindings
  (business_id, agent_actor_id, provider, operator_person_id)
  values ($1, $2, $3, $4)`;

async function runtimeCannotWrite(): Promise<void> {
  const { world } = harness;
  const values = [world.alpha, world.agent.actorId, 'claude', world.ada.personId];
  expect(
    await world.db.app.withBusiness(
      world.alpha,
      async (tx) => await tx.query('select * from public.agent_model_bindings'),
    ),
  ).toEqual([]);
  for (const sql of [
    INSERT,
    'update public.agent_model_bindings set provider = $3 where business_id = $1 and agent_actor_id = $2 and operator_person_id = $4',
    'delete from public.agent_model_bindings where business_id = $1 and agent_actor_id = $2 and provider = $3 and operator_person_id = $4',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- each denied statement needs its own transaction
    await expect(
      world.db.app.withBusiness(world.alpha, async (tx) => await tx.query(sql, values)),
    ).rejects.toMatchObject({ code: '42501' });
  }
}

async function tenantIsolation(): Promise<void> {
  const { world } = harness;
  await world.db.admin.execute(INSERT, [
    world.alpha,
    world.agent.actorId,
    'claude',
    world.ada.personId,
  ]);
  expect(
    await world.db.app.withBusiness(
      world.bravo,
      async (tx) => await tx.query('select * from public.agent_model_bindings'),
    ),
  ).toEqual([]);
  expect(
    await world.db.app.withBusiness(
      world.alpha,
      async (tx) => await tx.query('select provider from public.agent_model_bindings'),
    ),
  ).toEqual([{ provider: 'claude' }]);
  const [table] = await world.db.admin.execute<{ enabled: boolean; forced: boolean }>(
    `select relrowsecurity as enabled, relforcerowsecurity as forced
     from pg_class where oid = 'public.agent_model_bindings'::regclass`,
  );
  expect(table).toEqual({ enabled: true, forced: true });
}

async function invalidRelationships(): Promise<void> {
  const { world } = harness;
  const cases = [
    [world.alpha, world.ada.actorId, 'claude', world.ada.personId],
    [world.bravo, world.agent.actorId, 'claude', world.bea.personId],
    [world.alpha, world.agent.actorId, 'claude', world.bea.personId],
    [world.alpha, world.agent.actorId, 'replay', world.ada.personId],
  ];
  for (const values of cases) {
    // oxlint-disable-next-line no-await-in-loop -- each constraint refusal rolls back its own statement
    await expect(
      world.db.admin.execute(
        `${INSERT} on conflict (business_id, agent_actor_id)
    do update set provider = excluded.provider, operator_person_id = excluded.operator_person_id`,
        values,
      ),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^23/u) });
  }
}

describe.skipIf(serverUrl === undefined)(
  'provider bindings are operator-owned tenant records',
  () => {
    it(
      'an existing agent starts unbound, and runtime can neither issue, change nor delete bindings',
      runtimeCannotWrite,
    );
    it(
      'RLS hides a binding from another business while retaining it for its own business',
      tenantIsolation,
    );
    it(
      'database constraints reject person actors, foreign actors/operators and unknown providers',
      invalidRelationships,
    );
  },
);
