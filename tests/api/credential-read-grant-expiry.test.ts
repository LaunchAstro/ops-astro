// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: An API-2 read repeats grant authority after the audit wait and records only the final outcome.
// oxlint-disable max-lines-per-function -- the suite groups two independent authority races
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bearer, serverUrl, type Answer } from '../acceptance/world.ts';
import { blockedBefore, hold, instantOf, waiterOf, waitPast } from '../support/lock-wait-race.ts';
import { harness, openWorld } from './api-2-agent-credential-world.ts';
import { asCredential, issued } from './api-2-agent-credential-use-world.ts';

openWorld();

async function expireDuringRead(
  action: 'read' | 'write',
  send: () => Promise<Answer>,
): Promise<Answer> {
  const { world } = harness;
  const expiry = await instantOf(
    world.db,
    `update public.grants set expires_at = clock_timestamp() + interval '3 seconds'
      where business_id = $1 and subject_kind = 'person' and subject_id = $2
        and collection = 'task' and action = $3 and revoked_at is null
      returning expires_at::text as at`,
    [world.alpha, world.noah.personId, action],
  );
  const held = await hold(world.db, async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [world.alpha]);
  });
  const pending = send();
  try {
    expect(await blockedBefore(world.db, held, expiry)).toBe(true);
    await waitPast(world.db, expiry);
  } finally {
    await held.letGo();
  }
  return await pending;
}

async function restoreGrants(): Promise<void> {
  const { world } = harness;
  await world.db.admin.execute(
    `update public.grants set expires_at = null where business_id = $1
       and subject_kind = 'person' and subject_id = $2 and collection = 'task'`,
    [world.alpha, world.noah.personId],
  );
}

async function auditOf(credentialId: string, command: string) {
  return await harness.world.db.admin.execute<{
    readonly outcome: string;
    readonly code: string | null;
  }>(
    `select e.outcome, e.refusal_code as code from public.audit_events e
       join public.agent_credentials c on c.business_id = e.business_id and c.agent_actor_id = e.actor_id
      where c.id = $1 and e.command = $2 order by e.seq`,
    [credentialId, command],
  );
}

describe.skipIf(serverUrl === undefined)(
  'credential reads after a grant expires in the audit wait',
  () => {
    it('refuses a task read and keeps only its refusal audit when the read grant expires', async () => {
      await restoreGrants();
      const credential = await issued(
        { scope: [{ collection: 'task', action: 'read' }] },
        harness.world.noah.token,
      );
      const read = async () =>
        await asCredential(
          'task.read',
          { recordId: harness.alphaTask.id },
          bearer(credential.secret),
        );
      expect((await read()).code).toBe('ok');
      const answer = await expireDuringRead('read', read);
      expect({ status: answer.status, code: answer.code }).toEqual({
        status: 403,
        code: 'SCOPE_NOT_GRANTED',
      });
      expect(JSON.stringify(answer.body)).not.toContain(harness.alphaTask.id);
      expect(await auditOf(credential.id, 'task.read')).toEqual([
        { outcome: 'applied', code: null },
        { outcome: 'refused', code: 'SCOPE_NOT_GRANTED' },
      ]);
    }, 30_000);

    it('drops an expired write from capabilities while the read grant remains live', async () => {
      await restoreGrants();
      const credential = await issued(
        {
          scope: [
            { collection: 'task', action: 'read' },
            { collection: 'task', action: 'write' },
          ],
        },
        harness.world.noah.token,
      );
      const read = async () =>
        await asCredential('session.capabilities', {}, bearer(credential.secret));
      const first = await read();
      expect(first.body['grants']).toContainEqual({ collection: 'task', action: 'write' });
      const answer = await expireDuringRead('write', read);
      expect(answer.code).toBe('ok');
      expect(answer.body['grants']).toContainEqual({ collection: 'task', action: 'read' });
      expect(answer.body['grants']).not.toContainEqual({ collection: 'task', action: 'write' });
      expect(await auditOf(credential.id, 'session.capabilities')).toEqual([
        { outcome: 'applied', code: null },
        { outcome: 'applied', code: null },
      ]);
    }, 30_000);
  },
);

it.skipIf(serverUrl === undefined)(
  'a replayed queue omits work trashed while its audit waits',
  async () => {
    const { world } = harness;
    const { subject } = await harness.approvedReservation();
    const operationId = randomUUID();
    const read = async () => await harness.asAgent('task.queue', { operationId });
    const first = await read();
    expect(first.code).toBe('ok');
    expect(first.text).toContain(subject.id);
    const held = await hold(world.db, async (execute) => {
      await execute('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [world.alpha]);
    });
    const pending = read();
    try {
      await waiterOf(world.db, held);
      await world.db.admin.execute(
        `update public.records set deleted_at = clock_timestamp(), deleted_by_actor_id = $3,
           trash_batch_id = $4 where business_id = $1 and id = $2`,
        [world.alpha, subject.id, world.ada.actorId, randomUUID()],
      );
    } finally {
      await held.letGo();
    }
    const answer = await pending;
    expect(answer.code).toBe('ok');
    expect(answer.text).not.toContain(subject.id);
    const audit = await world.db.admin.execute<{ readonly outcome: string }>(
      'select outcome from public.audit_events where business_id = $1 and operation_id = $2 order by seq',
      [world.alpha, operationId],
    );
    expect(audit).toEqual([{ outcome: 'applied' }, { outcome: 'replayed' }]);
  },
  30_000,
);
