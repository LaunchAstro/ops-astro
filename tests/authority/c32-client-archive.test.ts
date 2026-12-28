// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Client archive (#2209): client.archive and client.unarchive under record:manage hide a client from client.list, mark it archived on the Access read, and bring it back, audited; a client with open tasks is refused with the count; no task links to an archived client; another person, a manager held at one client, the client person, an agent and another business are refused and change nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A client archived and brought back (#2209): `client.archive` hides a client
// of this business from `client.list` and marks it archived on the Access
// read (whose pickers skip it, `tests/surfaces/an-archived-client-is-named-on-
// access-but-never-offered.test.tsx`), and `client.unarchive` undoes both. Both are tracked actions under
// `record:manage`, never an agent's. A client with an open task (live, in a
// state that is neither completed nor cancelled) is refused with the count,
// and nothing new links a task to an archived client.
//
// Ada is alpha's owner and holds every key the surface declares; Mia holds the
// task keys and nothing else; Tia is given `record:manage` at one client
// only; Bea is bravo's, with `access:manage` and
// `record:write` there; the client person and the agent stand on alpha's
// task. Every name below is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { agentPath, bearer, call, serverUrl } from '../acceptance/world.ts';
import {
  as,
  clientToken,
  createClient,
  credential,
  detailOf,
  harness,
  listClients,
  outcome,
  previewOf,
  member,
  rowsOf,
  tia,
  tiaToken,
  useClientsWorld,
} from './c32-clients-world.ts';
import { grantTo } from '../commands/fixture.ts';

useClientsWorld();

const archive = async (clientId: string, token = harness.world.ada.token, key = 'alpha') =>
  await as('/client/archive', { operationId: randomUUID(), clientId }, token, key);
const unarchive = async (clientId: string, token = harness.world.ada.token, key = 'alpha') =>
  await as('/client/unarchive', { operationId: randomUUID(), clientId }, token, key);

const listed = async (token = harness.world.ada.token, key = 'alpha'): Promise<string[]> => {
  const answer = await listClients(token, key);
  expect(answer.status, 'client.list').toBe(200);
  return (answer.body['clients'] as readonly { clientId: string }[]).map((c) => c.clientId);
};
/** The client as the Access read carries it: still named, and marked when archived. */
const onAccess = async (clientId: string): Promise<Record<string, unknown> | undefined> =>
  (
    (await previewOf(String(harness.world.ada.personId))).clientRecords as readonly Record<
      string,
      unknown
    >[]
  ).find((c) => c['clientId'] === clientId);

/** How many records a business holds, live or trashed: a refusal leaves it unchanged. */
const recordsOf = async (businessId: string): Promise<number> =>
  Number(
    (
      await harness.world.db.admin.execute<{ n: string }>(
        'select count(*)::text as n from public.records where business_id = $1',
        [businessId],
      )
    )[0]?.n,
  );

/** A fresh task of alpha's linked to `client`, at its revision after the link. */
const linkedTask = async (client: string, title: string) => {
  const task = await harness.freshTask(title);
  const linked = await harness.asPerson('task.set_party', {
    operationId: randomUUID(),
    recordId: task.id,
    expectedRevision: task.revision,
    fields: { client },
  });
  expect(outcome(linked), `link ${title}`).toEqual({ status: 200, code: 'ok' });
  return { id: task.id, revision: Number(detailOf(linked)['revision'] ?? linked.body['revision']) };
};

describe.skipIf(serverUrl === undefined)('a client archived and brought back', () => {
  it('an archived client leaves client.list and is marked on the Access read, and unarchive brings it back', async () => {
    const name = `Archive Clinic ${randomUUID().slice(0, 6)}`;
    const client = await createClient(name);
    expect(await listed()).toContain(client);
    expect(await onAccess(client)).toEqual({ clientId: client, name });
    const done = await archive(client);
    expect(outcome(done)).toEqual({ status: 200, code: 'ok' });
    expect(detailOf(done)['clientId']).toBe(client);
    expect(await listed()).not.toContain(client);
    expect(await onAccess(client)).toEqual({ clientId: client, name, archived: true });
    const back = await unarchive(client);
    expect(outcome(back)).toEqual({ status: 200, code: 'ok' });
    expect(await listed()).toContain(client);
    expect(await onAccess(client)).toEqual({ clientId: client, name });
  });

  it('each is audited as its own tracked action with the actor', async () => {
    const client = await createClient(`Audited Clinic ${randomUUID().slice(0, 6)}`);
    expect(outcome(await archive(client))).toEqual({ status: 200, code: 'ok' });
    expect(outcome(await unarchive(client))).toEqual({ status: 200, code: 'ok' });
    const events = await harness.world.db.admin.execute<{ command: string; actor: string }>(
      `select command, actor_id::text as actor from public.audit_events
        where business_id = $1 and command in ('client.archive', 'client.unarchive')
          and subject_record_id = $2 and outcome = 'applied'
        order by seq`,
      [harness.world.alpha, client],
    );
    expect(events).toEqual([
      { command: 'client.archive', actor: harness.world.ada.actorId },
      { command: 'client.unarchive', actor: harness.world.ada.actorId },
    ]);
  });

  it('a client with open tasks is refused with the count, and a completed or trashed task does not count', async () => {
    const client = await createClient(`Busy Clinic ${randomUUID().slice(0, 6)}`);
    await linkedTask(client, 'open one');
    await linkedTask(client, 'open two');
    const finished = await linkedTask(client, 'finished');
    const completed = await harness.asPerson('task.complete', {
      operationId: randomUUID(),
      recordId: finished.id,
      expectedRevision: finished.revision,
    });
    expect(outcome(completed), 'complete').toEqual({ status: 200, code: 'ok' });
    const binned = await linkedTask(client, 'binned');
    const trashed = await harness.asPerson('task.trash', {
      operationId: randomUUID(),
      recordId: binned.id,
      expectedRevision: binned.revision,
    });
    expect(outcome(trashed), 'trash').toEqual({ status: 200, code: 'ok' });
    const before = await rowsOf(harness.world.alpha);
    const refused = await archive(client);
    expect(outcome(refused)).toEqual({ status: 409, code: 'CLIENT_HAS_OPEN_TASKS' });
    expect(JSON.stringify(refused.body)).toContain('2 open tasks');
    expect(await rowsOf(harness.world.alpha)).toEqual(before);
    expect(await listed()).toContain(client);
  });

  it('no task links to an archived client: task.set_party answers NOT_FOUND and writes nothing', async () => {
    const client = await createClient(`Closed Clinic ${randomUUID().slice(0, 6)}`);
    expect(outcome(await archive(client))).toEqual({ status: 200, code: 'ok' });
    const task = await harness.freshTask('a task for a closed client');
    const answer = await harness.asPerson('task.set_party', {
      operationId: randomUUID(),
      recordId: task.id,
      expectedRevision: task.revision,
      fields: { client },
    });
    expect(outcome(answer)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(answer.body['names']).toEqual(['client']);
    const stored = await harness.world.db.admin.execute<{ client: string | null }>(
      'select uuid_7::text as client from public.records where business_id = $1 and id = $2',
      [harness.world.alpha, task.id],
    );
    expect(stored).toEqual([{ client: null }]);
  });

  it('no onboarding starts on an archived client: onboarding.start answers NOT_FOUND and lays out nothing', async () => {
    const client = await createClient(`Gone Clinic ${randomUUID().slice(0, 6)}`);
    expect(outcome(await archive(client))).toEqual({ status: 200, code: 'ok' });
    const before = await recordsOf(harness.world.alpha);
    const answer = await harness.asPerson('onboarding.start', {
      operationId: randomUUID(),
      clientId: client,
      templateKey: 'standard',
    });
    expect(outcome(answer)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(await recordsOf(harness.world.alpha)).toBe(before);
  });

  it('no subtask takes an archived client from its parent: task.create answers NOT_FOUND on client and writes nothing', async () => {
    const client = await createClient(`Done Clinic ${randomUUID().slice(0, 6)}`);
    const parent = await linkedTask(client, 'a finished parent');
    const completed = await harness.asPerson('task.complete', {
      operationId: randomUUID(),
      recordId: parent.id,
      expectedRevision: parent.revision,
    });
    expect(outcome(completed), 'complete').toEqual({ status: 200, code: 'ok' });
    expect(outcome(await archive(client))).toEqual({ status: 200, code: 'ok' });
    const before = await recordsOf(harness.world.alpha);
    const answer = await harness.asPerson('task.create', {
      operationId: randomUUID(),
      parentId: parent.id,
      fields: { title: 'a subtask of a closed client' },
    });
    expect(outcome(answer)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(answer.body['names']).toEqual(['client']);
    expect(await recordsOf(harness.world.alpha)).toBe(before);
  });

  it('archiving twice, or unarchiving a live client, is refused by name', async () => {
    const client = await createClient(`Twice Clinic ${randomUUID().slice(0, 6)}`);
    expect(outcome(await unarchive(client))).toEqual({ status: 409, code: 'CLIENT_NOT_ARCHIVED' });
    expect(outcome(await archive(client))).toEqual({ status: 200, code: 'ok' });
    expect(outcome(await archive(client))).toEqual({
      status: 409,
      code: 'CLIENT_ALREADY_ARCHIVED',
    });
  });

  it('person: without record:manage, as the client person or as an agent, archive is refused and nothing changes', async () => {
    const client = await createClient(`Guarded Clinic ${randomUUID().slice(0, 6)}`);
    const before = await rowsOf(harness.world.alpha);
    const mia = await archive(client, harness.world.mia.token);
    expect(outcome(mia)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    const outsider = await archive(client, clientToken);
    expect(outcome(outsider)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    // The agent on its pickup's delegation, as an agent calls: archive is outside every delegation.
    const agent = await call(
      harness.world.api,
      agentPath('alpha', '/client/archive'),
      { operationId: randomUUID(), clientId: client },
      { ...bearer(harness.world.agent.token), [DELEGATION_HEADER]: credential },
    );
    expect(outcome(agent)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    expect(await rowsOf(harness.world.alpha)).toEqual(before);
    expect(await listed()).toContain(client);
  });

  it('client: record:manage held at one client reaches neither that client nor another of the business', async () => {
    const own = await createClient(`Own Clinic ${randomUUID().slice(0, 6)}`);
    const other = await createClient(`Other Clinic ${randomUUID().slice(0, 6)}`);
    await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
      await grantTo(tx, member(tia), 'manage', { kind: 'party', id: own }, false, 'record');
    });
    const before = await rowsOf(harness.world.alpha);
    const refusal = { status: 403, code: 'SCOPE_NOT_GRANTED' };
    expect(outcome(await archive(own, tiaToken)), 'own client').toEqual(refusal);
    expect(outcome(await archive(other, tiaToken)), 'other client').toEqual(refusal);
    expect(await rowsOf(harness.world.alpha)).toEqual(before);
    expect(await listed()).toEqual(expect.arrayContaining([own, other]));
  });

  it("business: bravo cannot archive or unarchive alpha's client, and the refusal names nothing of it", async () => {
    const name = `Alpha Only ${randomUUID().slice(0, 6)}`;
    const client = await createClient(name);
    const before = await rowsOf(harness.world.alpha);
    for (const sent of [
      await archive(client, harness.world.bea.token, 'bravo'),
      await unarchive(client, harness.world.bea.token, 'bravo'),
    ]) {
      expect(sent.status).toBeGreaterThanOrEqual(400);
      expect([403, 404]).toContain(sent.status);
      expect(JSON.stringify(sent.body)).not.toContain(name);
    }
    expect(await rowsOf(harness.world.alpha)).toEqual(before);
    expect(await listed()).toContain(client);
  });
});
