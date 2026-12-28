// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #1009: an agent task.comment whose comment grant was revoked during its task lock wait, and a credential.issue whose credential:write was revoked while it waited on the access lock, are each refused and write nothing
//
// #1009 items 1 and 2. An agent's `task.comment` parks on its task row while the
// delegating person's comment grant is revoked; a person's `credential.issue`
// parks on the business's access lock while an access revocation, holding that
// lock, revokes their `credential:write`. Each must be refused and write nothing.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { connect, mintDelegation, revokeGrant } from '../../packages/core-records/src/index.ts';
import { aiWorld, created, type AiWorld } from './ai-assign-world.ts';
import { codeOf } from './agent-fixture.ts';
import { grantTo } from './fixture.ts';
import { hold, holdRow, waiterOf } from '../support/lock-wait-race.ts';
import { serverUrl } from '../acceptance/world.ts';

let w: AiWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await aiWorld('revoked_in_wait');
}, 180_000);
afterAll(async () => {
  await w?.world.drop();
});

/** A credential for the world's agent, delegated by `p` to read and comment on one task. */
const commentCredentialOn = async (task: string): Promise<string> =>
  await w.world.db.app.withBusiness(w.world.business, async (tx) => {
    const minted = await mintDelegation(tx, {
      agentActorId: w.world.agentActorId,
      delegatePersonId: w.p.personId,
      mintedByActorId: w.p.actorId,
      purpose: 'comment_wait',
      collections: ['task'],
      actions: ['read', 'comment'],
      purposeScope: { kind: 'record', id: task },
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    if (!minted.ok) throw new Error(minted.refusal.code);
    return minted.value.credential;
  });

const commentsSaying = async (body: string): Promise<number> =>
  (
    await w.world.db.admin.execute('select id from public.records where data ->> $1 = $2', [
      'body',
      body,
    ])
  ).length;

const agentComment = (task: string, body: string) => ({
  command: 'task.comment',
  operationId: randomUUID(),
  recordId: task,
  body,
  audience: 'internal',
});

it.skipIf(serverUrl === undefined)(
  'an agent task comment whose delegating comment grant was revoked during its task lock wait is refused and writes nothing',
  async () => {
    const task = await created(w, w.p, 'commented on');
    const credential = await commentCredentialOn(task);
    // The same call with nothing in its way is not refused, so the refusal below is the revocation's.
    const control = await w.world.asAgent(agentComment(task, 'before the wait'), credential);
    expect(codeOf(control)).toBe('not-a-refusal');

    const held = await holdRow(
      w.world.db,
      'select id from public.records where id = $1 for update',
      [task],
    );
    const revoker = connect(w.world.db.appUrl);
    const pending = w.world.asAgent(agentComment(task, 'written on revoked authority'), credential);
    try {
      await waiterOf(w.world.db, held);
      await revoker.withBusiness(w.world.business, async (tx) => {
        await revokeGrant(tx, w.p.grants.comment);
      });
    } finally {
      await held.letGo();
      await revoker.close();
    }
    const result = await pending;
    expect({
      code: codeOf(result),
      written: await commentsSaying('written on revoked authority'),
    }).toEqual({ code: 'DELEGATION_NARROWED', written: 0 });
  },
);

/** A person's `credential.issue` of one task read key for a day. */
const issue = (purpose: string) => ({
  command: 'credential.issue',
  operationId: randomUUID(),
  scope: [{ collection: 'task', action: 'read' }],
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  purpose,
});
/** The credentials issued under this purpose. */
const issued = async (purpose: string): Promise<number> =>
  (
    await w.world.db.admin.execute(
      'select id from public.agent_credentials where business_id = $1 and purpose = $2',
      [w.world.business, purpose],
    )
  ).length;

it.skipIf(serverUrl === undefined)(
  'a credential issue whose credential:write was revoked while it waited on the access lock is refused and issues nothing',
  async () => {
    const issuer = w.q;
    const write = await w.world.db.app.withBusiness(
      w.world.business,
      async (tx) => await grantTo(tx, issuer, 'write', undefined, false, 'credential'),
    );
    // With nothing in its way the issue is not refused, so the refusal below is the revocation's.
    expect(codeOf(await w.world.asPerson(issuer, issue('issued before the wait')))).toBe(
      'not-a-refusal',
    );
    expect(await issued('issued before the wait')).toBe(1);

    // The revoker as `access.revoke` runs: the access lock first, the grant row written under it.
    const held = await hold(
      w.world.db,
      async (execute) => {
        await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `access:${w.world.business}`,
        ]);
      },
      async (execute) => {
        await execute(
          'update public.grants set revoked_at = greatest(now(), granted_at) where id = $1',
          [write],
        );
      },
    );
    const pending = w.world.asPerson(issuer, issue('issued on revoked authority'));
    try {
      await waiterOf(w.world.db, held);
    } finally {
      await held.letGo();
    }
    const result = await pending;
    expect({
      code: codeOf(result),
      issued: await issued('issued on revoked authority'),
    }).toEqual({ code: 'SCOPE_NOT_GRANTED', issued: 0 });
  },
);
