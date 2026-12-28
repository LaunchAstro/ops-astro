// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Client and person separation for the client book's facts: client.list gives a team member each reached client's industry and its open tasks counted over the tasks that reader may read, never another business's or an unreached client's, and an outside person the names alone.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The client book's facts beside each name, for the side panel's industry
// line and its "n open" count (production variant: business, client and
// person separation). `client.list` gives a team member each client's
// industry, as its record holds it, and its open tasks: live, neither
// completed nor cancelled, and only those the reader may read now. A client
// another business holds, or one the reader's grants do not reach, is never
// named or counted, and a client login reads the names alone. Every name is
// made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { tokenFor } from '../acceptance/cast.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  clientToken,
  detailOf,
  harness,
  listClients,
  member,
  outcome,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { enrol, grantTo, shareWithClient, WHOLE_BUSINESS } from '../commands/fixture.ts';
import { freshClient, update } from './client-record-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

interface Listed {
  readonly clientId: string;
  readonly name: string;
  readonly industry?: unknown;
  readonly open?: unknown;
}

const revisionOf = async (recordId: string): Promise<number> => {
  const [row] = await harness.world.db.admin.execute<{ readonly revision: string }>(
    'select revision::text as revision from public.records where id = $1',
    [recordId],
  );
  return Number(row?.revision);
};

/** A task made by `token`'s holder in `key`'s business and filed for `clientId`, its id. */
async function taskFor(clientId: string, title: string, token?: string, key = 'alpha') {
  const made = await as(
    '/task/create',
    { operationId: randomUUID(), fields: { title } },
    token,
    key,
  );
  expect(outcome(made), `create ${title}`).toEqual(OK);
  const taskId = String(made.body['recordId'] ?? detailOf(made)['recordId']);
  const filed = await as(
    '/task/set_party',
    {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: await revisionOf(taskId),
      fields: { client: clientId },
    },
    token,
    key,
  );
  expect(outcome(filed), `file ${title}`).toEqual(OK);
  return taskId;
}

async function complete(taskId: string): Promise<void> {
  const done = await as('/task/complete', {
    operationId: randomUUID(),
    recordId: taskId,
    expectedRevision: await revisionOf(taskId),
  });
  expect(outcome(done), `complete ${taskId}`).toEqual(OK);
}

/** The book a caller reads; the read must answer. */
async function bookOf(token: string, key = 'alpha'): Promise<readonly Listed[]> {
  const answer = await listClients(token, key);
  expect(outcome(answer), `client.list ${key}`).toEqual(OK);
  return answer.body['clients'] as readonly Listed[];
}

const entry = (book: readonly Listed[], clientId: string): Listed | undefined =>
  book.find((one) => one.clientId === clientId);

/** A client of alpha's with `industry` saved on its record (none when null). */
async function clientIn(prefix: string, industry: string | null) {
  const client = await freshClient(prefix);
  if (industry !== null) {
    const saved = await update(client.id, client.revision, { industry });
    expect(outcome(saved), `industry ${industry}`).toEqual(OK);
  }
  return client.id;
}

describe.skipIf(serverUrl === undefined)("the client book's industry and open count", () => {
  it("a team member reads each client's industry and its open tasks, and a completed task or another business's never counts", async () => {
    const { world } = harness;
    const dental = await clientIn('Harbour Dental', 'Dental');
    const plain = await clientIn('Quiet Plumbing', null);
    await taskFor(dental, 'Quote the clinic fit-out');
    await taskFor(dental, 'Draft the recall email');
    await complete(await taskFor(dental, 'Send the welcome pack'));

    const bravoName = `Bravo Only Vets ${randomUUID().slice(0, 6)}`;
    const bravoClient = String(
      detailOf(
        await as(
          '/client/create',
          { operationId: randomUUID(), name: bravoName },
          world.bea.token,
          'bravo',
        ),
      )['clientId'],
    );
    // Filing a task for a client asks task:share, which Bea holds in her own business.
    await world.db.app.withBusiness(world.bravo, async (tx) => {
      await grantTo(tx, member(world.bea), 'share', WHOLE_BUSINESS, false, 'task');
    });
    await taskFor(bravoClient, 'Bravo only work', world.bea.token, 'bravo');

    const book = await bookOf(world.ada.token);
    expect(entry(book, dental)).toMatchObject({ industry: 'Dental', open: 2 });
    expect(entry(book, plain)).toMatchObject({ industry: null, open: 0 });
    expect(Object.keys(entry(book, dental) ?? {}).toSorted()).toEqual([
      'clientId',
      'industry',
      'name',
      'open',
    ]);
    const raw = JSON.stringify(book);
    expect(raw).not.toContain(bravoClient);
    expect(raw).not.toContain(bravoName);

    expect(entry(await bookOf(world.bea.token, 'bravo'), bravoClient)).toMatchObject({ open: 1 });
  });

  it('a person whose grant reaches one client reads it alone, and counts only the open tasks they may read', async () => {
    const { world } = harness;
    const theirs = await clientIn('Reached Physio', 'Physio');
    const other = await clientIn('Unreached Optometry', 'CANARY-optometry-2929');
    const first = await taskFor(theirs, 'Physio landing page');
    await taskFor(theirs, 'Physio ads');
    await taskFor(other, 'Optometry audit');

    const uma = await enrol(world.db.app, world.alpha, `uma-${randomUUID().slice(0, 8)}`);
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, member(uma), 'write', { kind: 'party', id: theirs }, false, 'record');
    });
    const umaToken = await tokenFor(uma.presented.subject);

    // A grant at the client reaches its record, not its tasks: none counted.
    const before = await bookOf(umaToken);
    expect(before.map((one) => one.clientId)).toEqual([theirs]);
    expect(before[0]).toMatchObject({ industry: 'Physio', open: 0 });
    expect(JSON.stringify(before)).not.toContain('CANARY-optometry-2929');

    // One task granted to read: that one counts, the other stays uncounted.
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, member(uma), 'read', { kind: 'record', id: first }, false, 'task');
    });
    expect((await bookOf(umaToken))[0]).toMatchObject({ open: 1 });

    // The owner, another person, reads both of the client's open tasks.
    expect(entry(await bookOf(world.ada.token), theirs)).toMatchObject({ open: 2 });
  });

  it('a person outside the team, granted at a client, reads its name and no industry or count', async () => {
    const { world } = harness;
    const client = await clientIn('Outside Reach Dental', 'CANARY-outside-dental-2929');
    await taskFor(client, 'Outside reach work');
    const outsider = await shareWithClient(
      world.db.app,
      world.alpha,
      member(world.ada),
      harness.alphaTask.id,
    );
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, outsider, 'read', { kind: 'party', id: client }, false, 'record');
    });
    const book = await bookOf(await tokenFor(outsider.presented.subject));
    expect(book).toEqual([
      { clientId: client, name: entry(await bookOf(world.ada.token), client)?.name },
    ]);
    expect(JSON.stringify(book)).not.toContain('CANARY-outside-dental-2929');
    // The world's own client login, sharing one task, still reads an empty book.
    expect(await bookOf(clientToken)).toEqual([]);
  });

  it('an archived client is in no book: not its name, industry or count, for a teammate or a person granted at it', async () => {
    const { world } = harness;
    const client = await freshClient('Archived Clinic');
    const saved = await update(client.id, client.revision, { industry: 'CANARY-archived-2929' });
    expect(outcome(saved), 'industry').toEqual(OK);
    await complete(await taskFor(client.id, 'Archived clinic hand-over'));
    const archived = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect(outcome(archived), 'archive').toEqual(OK);

    const uma = await enrol(world.db.app, world.alpha, `uma-${randomUUID().slice(0, 8)}`);
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, member(uma), 'write', { kind: 'party', id: client.id }, false, 'record');
    });
    const team = await bookOf(world.ada.token);
    expect(entry(team, client.id)).toBeUndefined();
    expect(JSON.stringify(team)).not.toContain('CANARY-archived-2929');
    // Her one grant is at the archived client: a book with nothing in it.
    expect(await bookOf(await tokenFor(uma.presented.subject))).toEqual([]);
  });
});
