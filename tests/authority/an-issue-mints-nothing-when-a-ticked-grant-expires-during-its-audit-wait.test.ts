// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: a credential issue asks the grants for its ticked keys after its audit chain wait: a grant that runs out during that wait mints nothing
//
// A credential issue asks the issuer's grants for its ticked keys after its
// last wait, the business audit chain key: a grant that runs out while the
// issue waits there mints nothing and releases no secret.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { createWorld, type World } from '../acceptance/world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import {
  codeOf,
  credentialsOf,
  detailOf,
  issueAs,
  issueBody,
  issuerIn,
} from './agent-credential-issuer.ts';

const serverUrl = databaseUrlFromEnvironment();

async function assertNothingKept(
  world: World,
  operationId: string,
  actorCount: number,
): Promise<void> {
  const [row] = await world.db.admin.execute<{
    actors: number;
    operations: number;
    applied: number;
  }>(
    `select
       (select count(*)::int from public.actors where business_id = $1) as actors,
       (select count(*)::int from public.operations where business_id = $1 and operation_id = $2) as operations,
       (select count(*)::int from public.audit_events where business_id = $1 and operation_id = $2 and outcome = 'applied') as applied`,
    [world.alpha, operationId],
  );
  expect(row).toEqual({ actors: actorCount, operations: 0, applied: 0 });
}

async function actorsBefore(world: World): Promise<number> {
  const [row] = await world.db.admin.execute<{ count: number }>(
    'select count(*)::int as count from public.actors where business_id = $1',
    [world.alpha],
  );
  return row?.count ?? 0;
}

const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let world: World;
beforeAll(async () => {
  if (serverUrl !== undefined) world = await createWorld('credential_issue_scope');
}, 180_000);
afterAll(async () => {
  await world?.close();
});

it.each(['task:write', 'credential:write'] as const)(
  'an issue whose %s grant expires during its audit chain wait mints nothing',
  async (key) => {
    const issuer = await issuerIn(world);
    const grantId = issuer.grants[key];
    const operationId = randomUUID();
    const actorCount = await actorsBefore(world);
    await world.db.admin.execute(
      "update public.grants set expires_at = clock_timestamp() + interval '3 seconds' where id = $1",
      [grantId],
    );
    const chain = await hold(world.db.appUrl, world.alpha, async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [world.alpha]);
    });
    let issuing: ReturnType<typeof issueAs> | undefined;
    try {
      issuing = issueAs(world, issuer, issueBody({ operationId }));
      await waitingOn(world.db.admin, 'advisory', 'audit_events');
      await expect
        .poll(
          async () => {
            const [row] = await world.db.admin.execute<{ expired: boolean }>(
              'select expires_at <= clock_timestamp() as expired from public.grants where id = $1',
              [grantId],
            );
            return row?.expired;
          },
          { timeout: 10_000 },
        )
        .toBe(true);
    } finally {
      await chain.letGo();
    }
    const answer = await issuing;
    await assertNothingKept(world, operationId, actorCount);
    expect({
      code: codeOf(answer),
      minted: (await credentialsOf(world, issuer)).length,
      releasesSecret: typeof detailOf(answer)['credential'] === 'string',
    }).toEqual({
      code: key === 'task:write' ? 'CREDENTIAL_SCOPE_WIDENS' : 'SCOPE_NOT_GRANTED',
      minted: 0,
      releasesSecret: false,
    });
  },
  30_000,
);
it('an issue whose requested expiry passes during its audit chain wait mints nothing', async () => {
  const issuer = await issuerIn(world);
  const operationId = randomUUID();
  const actorCount = await actorsBefore(world);
  const [clock] = await world.db.admin.execute<{ at: Date }>('select clock_timestamp() as at');
  const expiresAt = new Date((clock?.at.getTime() ?? 0) + 3000).toISOString();
  const chain = await hold(world.db.appUrl, world.alpha, async (tx) => {
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [world.alpha]);
  });
  let issuing: ReturnType<typeof issueAs> | undefined;
  try {
    issuing = issueAs(world, issuer, issueBody({ expiresAt, operationId }));
    await waitingOn(world.db.admin, 'advisory', 'audit_events');
    await expect
      .poll(
        async () => {
          const [row] = await world.db.admin.execute<{ expired: boolean }>(
            'select $1::timestamptz <= clock_timestamp() as expired',
            [expiresAt],
          );
          return row?.expired;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
  } finally {
    await chain.letGo();
  }
  const answer = await issuing;
  await assertNothingKept(world, operationId, actorCount);
  expect({
    code: codeOf(answer),
    minted: (await credentialsOf(world, issuer)).length,
    releasesSecret: typeof detailOf(answer)['credential'] === 'string',
  }).toEqual({ code: 'FIELD_VALUE_INVALID', minted: 0, releasesSecret: false });
}, 30_000);
