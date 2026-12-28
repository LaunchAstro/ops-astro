// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A client's tags kept by a teammate over the real application: add a new tag by name, add an existing one by name or id, remove one; each audited against the client and read back by record.get; one tag per name whatever its case, two adds at once included; repeat-safe on operationId; a task tag, service, person, client or another business's tag is never a client tag; bad names refused; an archived client's tags do not change.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A client's tags kept by a teammate over the real application: a client tag
// is a record of the `client_tag` type, its name once per business whatever
// its case. A teammate adds a new tag to a client by name, adds a tag the
// business already has (by name or by id) and removes one; each is saved, the
// audit trail keeps it against the client, and `record.get` lists the
// client's tags by name. Task tags are never taken for client tags, nor a
// client tag for anything else. Every command is safe to send twice. Every
// name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { outcome, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient, getRecord } from './client-record-world.ts';
import { actionsOf, addTo, send } from './client-contacts-commands-world.ts';
import { makeService } from './client-services-world.ts';
import {
  NO_TAG,
  TAG,
  addTag,
  stored,
  tagIdOf,
  tagRecord,
  tagRecordCount,
  tagsOf,
  unique,
} from './client-tags-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
const INVALID = { status: 422, code: 'FIELD_VALUE_INVALID' };

const detailOf = (answer: { readonly body: Readonly<Record<string, unknown>> }) =>
  answer.body['detail'] as Readonly<Record<string, unknown>>;

describe.skipIf(serverUrl === undefined)("a client's tags kept by a teammate", () => {
  it('a teammate adds a new tag, adds an existing tag and removes a tag; each is saved, audited against the client and read back by record.get', async () => {
    const client = await freshClient('Tagged Dental');
    const other = await freshClient('Other Tagged Dental');
    const fresh = unique('Nonprofit');
    const made = await send(TAG.add(client.id, fresh));
    expect(outcome(made)).toEqual(OK);
    const freshId = tagIdOf(made);
    expect(detailOf(made)).toEqual({
      recordId: freshId,
      clientRecordId: client.id,
      made: true,
      linked: true,
    });
    expect(await tagRecord(freshId)).toEqual({ type: 'client_tag', data: { name: fresh } });

    // The same name on another client, in another case, takes the tag the business has.
    const again = await send(TAG.add(other.id, `  ${fresh.toUpperCase()} `));
    expect(outcome(again)).toEqual(OK);
    expect(detailOf(again)).toEqual({
      recordId: freshId,
      clientRecordId: other.id,
      made: false,
      linked: true,
    });
    expect(await tagRecordCount(fresh)).toBe(1);

    // An existing tag picked by its id.
    const existing = await addTag(other.id, unique('Dental'));
    expect(outcome(await send(TAG.link(client.id, existing)))).toEqual(OK);
    const both = await tagsOf(client.id);
    expect(both.map((row) => row.tag).toSorted()).toEqual([freshId, existing].toSorted());
    const read = await getRecord(client.id);
    expect(outcome(read)).toEqual(OK);
    expect(read.body['tags']).toEqual(both.map((row) => ({ recordId: row.tag, name: row.name })));

    const removed = await send(TAG.unlink(client.id, freshId));
    expect(outcome(removed)).toEqual(OK);
    expect(detailOf(removed)).toEqual({ recordId: client.id, tagRecordId: freshId, removed: true });
    expect((await tagsOf(client.id)).map((row) => row.tag)).toEqual([existing]);
    // Removing a tag from one client keeps the tag, and the other client's.
    expect((await tagRecord(freshId))?.type).toBe('client_tag');
    expect((await tagsOf(other.id)).map((row) => row.tag)).toContain(freshId);

    const ada = { outcome: 'applied', actor: harness.world.ada.actorId };
    expect(await actionsOf('record.create', client.id)).toEqual([ada]);
    expect(await actionsOf('record.link', client.id)).toEqual([ada]);
    expect(await actionsOf('record.unlink', client.id)).toEqual([ada]);
  });

  it('two adds of one new name at once leave one tag on the client', async () => {
    const client = await freshClient('Raced Tag Cafe');
    const name = unique('Hospitality');
    const both = await Promise.all([
      send(TAG.add(client.id, name)),
      send(TAG.add(client.id, name.toLowerCase())),
    ]);
    expect(both.map((answer) => outcome(answer))).toEqual([OK, OK]);
    expect(new Set(both.map((answer) => tagIdOf(answer))).size).toBe(1);
    expect(await tagRecordCount(name)).toBe(1);
    expect(await tagsOf(client.id)).toHaveLength(1);
  });

  it('each tag command is safe to send twice: a replay answers as stored, and a second add or removal changes nothing', async () => {
    const client = await freshClient('Twice Tagged Gym');
    const name = unique('Fitness');
    const operationId = randomUUID();
    const first = await send(TAG.add(client.id, name), { operationId });
    const replay = await send(TAG.add(client.id, name), { operationId });
    expect(outcome(first)).toEqual(OK);
    expect(replay.body['detail']).toEqual(first.body['detail']);
    const tagId = tagIdOf(first);
    const byName = await send(TAG.add(client.id, name));
    expect(detailOf(byName)).toMatchObject({ made: false, linked: false });
    const byId = await send(TAG.link(client.id, tagId));
    expect(outcome(byId)).toEqual(OK);
    expect(detailOf(byId)['linked']).toBe(false);
    expect(await tagsOf(client.id)).toHaveLength(1);
    expect(outcome(await send(TAG.unlink(client.id, tagId)))).toEqual(OK);
    const twice = await send(TAG.unlink(client.id, tagId));
    expect(outcome(twice)).toEqual(OK);
    expect(detailOf(twice)['removed']).toBe(false);
    expect(await tagsOf(client.id)).toEqual([]);
  });

  it('a task tag, a service, a person, a client, another business’s client tag or no id at all is never reached as a client tag', async () => {
    const { world } = harness;
    const client = await freshClient('Kinds Apart Tags');
    const other = await freshClient('Kinds Apart Tags Other');
    const taskTag = await send(['/tag/create', { name: unique('Urgent') }]);
    expect(outcome(taskTag)).toEqual(OK);
    const taskTagId = String(detailOf(taskTag)['tagId']);
    const service = await makeService(unique('Tag Apart SEO'));
    const person = await addTo(client.id, { name: 'Pat Tagless' });
    const foreignClient = await freshClient('Bravo Tag Holder', world.bea.token, 'bravo');
    const foreign = await addTag(foreignClient.id, unique('Bravo Only'), {
      token: world.bea.token,
      key: 'bravo',
    });
    const before = await stored();
    const notTags = [
      taskTagId,
      service,
      person,
      other.id,
      client.id,
      foreign,
      randomUUID(),
      'not-an-id',
    ];
    for (const notTag of notTags) {
      for (const command of [TAG.link(client.id, notTag), TAG.unlink(client.id, notTag)]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        expect(outcome(await send(command)), `${command[0]} ${notTag}`).toEqual(NO_TAG);
      }
    }
    // A tag and another target together: refused by name.
    for (const body of [
      { recordId: client.id, tagRecordId: foreign, serviceRecordId: service },
      { recordId: client.id, tagRecordId: foreign, contactRecordId: person },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(['/record/link', body]);
      expect(outcome(refused), JSON.stringify(body)).toEqual(INVALID);
    }
    expect(await stored()).toEqual(before);
  });

  it('a tag name that is empty, too long, not text, or sent with other fields is refused by name, and a tag names its client', async () => {
    const client = await freshClient('Badly Tagged');
    const before = await stored();
    for (const fields of [
      { name: '' },
      { name: '   ' },
      { name: 'x'.repeat(41) },
      { name: 7 },
      { name: 'A\u0000B' },
      { name: 'Line\nbreak' },
      {},
      { name: 'Dental', colour: 'red' },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send([
        '/record/create',
        { type: 'client_tag', clientRecordId: client.id, fields },
      ]);
      expect(outcome(refused), JSON.stringify(fields)).toEqual(INVALID);
      expect(refused.body['names'], JSON.stringify(fields)).toEqual(['fields']);
    }
    // A client tag is always added to a client: a body naming none is refused.
    const named = await send([
      '/record/create',
      { type: 'client_tag', fields: { name: 'Dental' } },
    ]);
    expect(named.status).toBeGreaterThanOrEqual(400);
    expect(named.status).toBeLessThan(500);
    expect(await stored()).toEqual(before);
  });

  it('an archived client’s tags read and do not change', async () => {
    const client = await freshClient('Archived Tags');
    const kept = await addTag(client.id, unique('Kept'));
    expect(outcome(await send(['/client/archive', { clientId: client.id }]))).toEqual(OK);
    const before = await stored();
    for (const command of [
      TAG.add(client.id, unique('Late')),
      TAG.link(client.id, kept),
      TAG.unlink(client.id, kept),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await send(command)), command[0]).toEqual({
        status: 409,
        code: 'CLIENT_ARCHIVED',
      });
    }
    expect(await stored()).toEqual(before);
    expect((await getRecord(client.id)).body['tags']).toEqual([
      { recordId: kept, name: (await tagsOf(client.id))[0]?.name },
    ]);
  });
});
