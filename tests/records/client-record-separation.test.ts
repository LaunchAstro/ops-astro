// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Client facts (#2642) separation: a person without record:write, another business's client, a client outside the caller's grants, an archived client and a task record are each refused and change nothing; two businesses with a client each and one grant each never cross.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// #2642's separation proofs (production variant): a client's record is read
// and changed only by a caller whose grants reach that client, in that
// client's business, and never once the client is archived. Each refusal
// leaves every client, record and field change of every business as it was.
// The named isolation case stands two businesses with a client each and a
// person granted at one client only. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { enrol, grantTo } from '../commands/fixture.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  as,
  harness,
  member,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import {
  fieldOf,
  freshClient,
  getRecord,
  recordOf,
  stored,
  update,
} from './client-record-world.ts';

useClientsWorld();

const NOT_FOUND = { status: 404, code: 'NOT_FOUND' };

describe.skipIf(serverUrl === undefined)('a client record: who may read and change it', () => {
  it('a person without record:write is refused and nothing is written', async () => {
    const client = await freshClient('Keyless Clinic');
    const before = await stored();
    const refused = await update(
      client.id,
      client.revision,
      { industry: 'Optometry' },
      { token: harness.world.mia.token },
    );
    expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(await stored()).toEqual(before);
  });

  it("another business's client is refused NOT_FOUND, to read and to change, and nothing is written", async () => {
    const theirs = await freshClient('Bravo Clinic', harness.world.bea.token, 'bravo');
    const before = await stored();
    expect(outcome(await getRecord(theirs.id))).toEqual(NOT_FOUND);
    expect(outcome(await update(theirs.id, theirs.revision, { tier: 'Gold' }))).toEqual(NOT_FOUND);
    // The client's id in bravo's own path, by alpha's owner: not a member there.
    const across = await update(theirs.id, theirs.revision, { tier: 'Gold' }, { key: 'bravo' });
    expect(across.status).toBeGreaterThanOrEqual(401);
    expect(across.status).toBeLessThan(500);
    expect(await stored()).toEqual(before);
  });

  it("a client outside the caller's grants is refused, to read and to change, and nothing is written", async () => {
    const granted = await freshClient('Granted Clinic');
    const other = await freshClient('Ungranted Clinic');
    await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
      await grantTo(tx, member(tia), 'write', { kind: 'party', id: granted.id }, false, 'record');
    });
    const before = await stored();
    expect(outcome(await getRecord(other.id, tiaToken))).toEqual(NOT_FOUND);
    const refused = await update(other.id, other.revision, { tier: 'Gold' }, { token: tiaToken });
    expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(await stored()).toEqual(before);
    // The grant reaches the one client it names.
    const own = await update(granted.id, granted.revision, { tier: 'Gold' }, { token: tiaToken });
    expect(outcome(own)).toEqual({ status: 200, code: 'ok' });
  });

  it('an archived client is refused CLIENT_ARCHIVED and nothing is written; its record still reads', async () => {
    const client = await freshClient('Closed Clinic');
    await update(client.id, client.revision, { industry: 'Physio' });
    const archived = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect(outcome(archived)).toEqual({ status: 200, code: 'ok' });
    const record = await recordOf(client.id);
    expect(record.archived).toBe(true);
    expect(fieldOf(record, 'industry')?.value).toBe('Physio');
    const before = await stored();
    const refused = await update(client.id, record.revision, { industry: 'Chiro' });
    expect(outcome(refused)).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    expect(await stored()).toEqual(before);
  });

  it('a task record is not a client record: record.get and record.update answer NOT_FOUND', async () => {
    const task = await harness.freshTask('not a client');
    const before = await stored();
    expect(outcome(await getRecord(task.id))).toEqual(NOT_FOUND);
    expect(outcome(await update(task.id, task.revision, { tier: 'Gold' }))).toEqual(NOT_FOUND);
    expect(await stored()).toEqual(before);
  });
});

describe.skipIf(serverUrl === undefined)(
  'isolation: two businesses, two clients, one grant each',
  () => {
    it("each person, holding one grant at their own client, reads and changes that client's record and no other", async () => {
      const { world } = harness;
      const alphaClient = await freshClient('Isolation Alpha');
      const alphaOther = await freshClient('Isolation Alpha Other');
      const bravoClient = await freshClient('Isolation Bravo', world.bea.token, 'bravo');
      const bravoOther = await freshClient('Isolation Bravo Other', world.bea.token, 'bravo');
      // S2650-4: a person enrolled fresh in each business, each holding
      // exactly one grant, record:write at their own client (party scope),
      // and nothing else.
      const ola = await enrol(world.db.app, world.alpha, `ola-${randomUUID().slice(0, 8)}`);
      const ivy = await enrol(world.db.app, world.bravo, `ivy-${randomUUID().slice(0, 8)}`);
      const olaToken = await tokenFor(ola.presented.subject);
      const ivyToken = await tokenFor(ivy.presented.subject);
      await world.db.app.withBusiness(world.alpha, async (tx) => {
        await grantTo(
          tx,
          member(ola),
          'write',
          { kind: 'party', id: alphaClient.id },
          false,
          'record',
        );
      });
      await world.db.app.withBusiness(world.bravo, async (tx) => {
        await grantTo(
          tx,
          member(ivy),
          'write',
          { kind: 'party', id: bravoClient.id },
          false,
          'record',
        );
      });
      const grantsOf = async (person: typeof ivy) =>
        await world.db.admin.execute(
          `select scope_kind as kind, scope_id::text as scope, collection, action from public.grants
            where subject_id = any($1::uuid[]) and revoked_at is null`,
          [[person.personId, person.actorId]],
        );
      expect(await grantsOf(ola), "ola's grants").toEqual([
        { kind: 'party', scope: alphaClient.id, collection: 'record', action: 'write' },
      ]);
      expect(await grantsOf(ivy), "ivy's grants").toEqual([
        { kind: 'party', scope: bravoClient.id, collection: 'record', action: 'write' },
      ]);

      const mine = await update(
        alphaClient.id,
        alphaClient.revision,
        { tier: 'A' },
        { token: olaToken },
      );
      expect(outcome(mine)).toEqual({ status: 200, code: 'ok' });
      const hers = await update(
        bravoClient.id,
        bravoClient.revision,
        { tier: 'B' },
        { token: ivyToken, key: 'bravo' },
      );
      expect(outcome(hers)).toEqual({ status: 200, code: 'ok' });

      const before = await stored();
      for (const [id, revision, token, key, why] of [
        [bravoClient.id, bravoClient.revision + 1, olaToken, 'alpha', 'bravo client from alpha'],
        [bravoClient.id, bravoClient.revision + 1, olaToken, 'bravo', 'ola at bravo'],
        [alphaClient.id, alphaClient.revision + 1, ivyToken, 'bravo', 'alpha client from bravo'],
        [alphaClient.id, alphaClient.revision + 1, ivyToken, 'alpha', 'ivy at alpha'],
        [alphaOther.id, alphaOther.revision, olaToken, 'alpha', "ola at alpha's other client"],
        [bravoOther.id, bravoOther.revision, ivyToken, 'bravo', "ivy at bravo's other client"],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- each crossing measured alone
        const read = await getRecord(id, token, key);
        expect(read.status, `read: ${why}`).toBeGreaterThanOrEqual(401);
        expect(JSON.stringify(read.body)).not.toMatch(/Isolation (Alpha|Bravo)/u);
        // oxlint-disable-next-line no-await-in-loop
        const write = await update(id, revision, { tier: 'X' }, { token, key });
        expect(write.status, `write: ${why}`).toBeGreaterThanOrEqual(401);
      }
      expect(await stored()).toEqual(before);
      expect(
        await world.db.admin.execute(
          `select business_id::text as business, data ->> 'tier' as tier from public.records
          where id = any($1::uuid[]) order by 2`,
          [[alphaClient.id, bravoClient.id]],
        ),
      ).toEqual([
        { business: world.alpha, tier: 'A' },
        { business: world.bravo, tier: 'B' },
      ]);
    });
  },
);
