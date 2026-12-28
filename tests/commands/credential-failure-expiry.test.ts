// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: failure recording on a fresh transaction removes its event if the credential expires while waiting on another connection's audit lock

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { executeCredentialCommand } from '../../packages/core-commands/src/commands/credential-envelope.ts';
import { advisoryLock } from '../../packages/core-records/src/index.ts';
import { createWorld, serverUrl, type World } from '../acceptance/world.ts';
import { detailOf, issueAs, issueBody, issuerIn } from '../authority/agent-credential-issuer.ts';
import { gate, hold, waitingOn, type Held } from '../support/lock-waits.ts';
import { failingDatabase, insertsRecords, WriteFailed } from './credential-failure-fixture.ts';

const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let world: World;
beforeAll(async () => {
  if (serverUrl !== undefined) world = await createWorld('credfailureexpiry');
}, 120_000);
afterAll(async () => {
  await world?.close();
});

async function expired(credentialId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const [row] = await world.db.admin.execute<{ expired: boolean }>(
          'select expires_at <= clock_timestamp() as expired from public.agent_credentials where business_id = $1 and id = $2',
          [world.alpha, credentialId],
        );
        return row?.expired;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
}

it('a credential that expires during failure-recording audit wait keeps no failed event', async () => {
  const issuer = await issuerIn(world);
  const detail = detailOf(
    await issueAs(
      world,
      issuer,
      issueBody({
        expiresAt: new Date(Date.now() + 4000).toISOString(),
      }),
    ),
  );
  expect(typeof detail['credential']).toBe('string');
  const operationId = randomUUID();
  const fault = new WriteFailed();
  const ready = gate();
  let chain: Held | undefined;
  const db = failingDatabase(
    world.db.app,
    (text) => (insertsRecords(text) ? fault : undefined),
    async () => {
      chain = await hold(world.db.appUrl, world.alpha, (tx) => advisoryLock(tx, world.alpha));
      ready.release();
    },
  );
  const recording = executeCredentialCommand(
    db,
    world.alpha,
    {
      credential: String(detail['credential']),
      now: new Date(),
    },
    { command: 'task.create', operationId, fields: { title: 'failed task' } },
  ).catch((error: unknown) => error);
  await ready.promise;
  try {
    await waitingOn(world.db.admin, 'advisory', '');
    await expired(String(detail['credentialId']));
  } finally {
    await chain?.letGo();
  }
  expect((await recording) === fault).toBe(true);
  const events = await world.db.admin.execute(
    'select 1 from public.audit_events where operation_id = $1',
    [operationId],
  );
  expect(events).toEqual([]);
}, 30_000);
