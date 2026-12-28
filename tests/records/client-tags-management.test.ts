// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Only business-wide record writers create, rename and delete client tag names; client-scoped people and both agent credentials pick existing names; a client A grant cannot tag client B; rename follows every linked client and deletion removes every link; foreign tags, stale revisions and invalid names are refused unchanged.
/* eslint-disable max-lines-per-function -- behaviour cases share one real application world */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  give,
  harness,
  outcome,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import {
  freshClient,
  getRecord,
  standingCredential,
  delegationFor,
} from './client-record-world.ts';
import { send, sendAsAgent, sendWithCredential } from './client-contacts-commands-world.ts';
import {
  TAG,
  addTag,
  listClientTags,
  stored,
  tagRecord,
  tagsOf,
  unique,
} from './client-tags-world.ts';

useClientsWorld();
const OK = { status: 200, code: 'ok' };
const DENIED = { status: 403, code: 'SCOPE_NOT_GRANTED' };
const INVALID = { status: 422, code: 'FIELD_VALUE_INVALID' };
const rename = (tagRecordId: string, name: unknown, expectedRevision = 1) =>
  ['/client_tag/rename', { tagRecordId, name, expectedRevision }] as const;
const remove = (tagRecordId: string, expectedRevision = 1) =>
  ['/client_tag/delete', { tagRecordId, expectedRevision }] as const;

async function grantClient(clientId: string): Promise<void> {
  expect(
    outcome(
      await give({
        holderId: tia.personId,
        clientId,
        collection: 'record',
        action: 'write',
      }),
    ),
  ).toEqual(OK);
}

const typeRows = () =>
  harness.world.db.admin.execute(
    "select id from public.record_types where business_id = $1 and key = 'client_tag'",
    [harness.world.alpha],
  );

const auditSubjects = async (id: string) =>
  await harness.world.db.admin.execute<{ subject: string }>(
    "select subject_record_id::text as subject from public.audit_events where operation_id = $1 and outcome = 'applied' order by subject_record_id",
    [id],
  );

describe.skipIf(serverUrl === undefined)('business-wide client tag names', () => {
  it('a refused first mint leaves no tag type, field definitions or tag record', async () => {
    const client = await freshClient('First Scoped Mint');
    await grantClient(client.id);
    expect(await typeRows()).toEqual([]);
    const before = await stored();
    expect(
      outcome(await send(TAG.add(client.id, unique('Cannot Install')), { token: tiaToken })),
    ).toEqual(DENIED);
    expect(await typeRows()).toEqual([]);
    expect(await stored()).toEqual(before);
  });

  it('a client-scoped person picks existing names but cannot create a new name or manage names', async () => {
    const client = await freshClient('Scoped Tag Picker');
    const source = await freshClient('Shared Tag Source');
    const name = unique('Existing Industry');
    const tag = await addTag(source.id, name);
    await grantClient(client.id);
    const caller = { token: tiaToken };
    expect(outcome(await send(TAG.add(client.id, name.toUpperCase()), caller))).toEqual(OK);
    expect(outcome(await send(TAG.unlink(client.id, tag), caller))).toEqual(OK);
    expect(outcome(await send(TAG.link(client.id, tag), caller))).toEqual(OK);
    const before = await stored();
    for (const command of [
      TAG.add(client.id, unique('Forbidden Name')),
      rename(tag, unique('Renamed')),
      remove(tag),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await send(command, caller))).toEqual(DENIED);
    }
    expect(await stored()).toEqual(before);
    expect((await listClientTags(tiaToken)).body['canManage']).toBe(false);
    expect((await listClientTags(harness.world.ada.token)).body['canManage']).toBe(true);
  });

  it('a grant at client A cannot create, link or unlink a tag at client B', async () => {
    const a = await freshClient('Client A Tags');
    const b = await freshClient('Client B Tags');
    await grantClient(a.id);
    const name = unique('Shared Classification');
    const tag = await addTag(b.id, name);
    expect(outcome(await send(TAG.link(a.id, tag), { token: tiaToken }))).toEqual(OK);
    const before = await stored();
    for (const command of [
      TAG.add(b.id, name),
      TAG.add(b.id, unique('New Classification')),
      TAG.link(b.id, tag),
      TAG.unlink(b.id, tag),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await send(command, { token: tiaToken }))).toEqual(DENIED);
    }
    expect(await stored()).toEqual(before);
    const applied = await harness.world.db.admin.execute(
      "select id from public.audit_events where actor_id = $1 and subject_record_id = $2 and outcome = 'applied'",
      [tia.actorId, b.id],
    );
    expect(applied).toEqual([]);
  });

  it('both agent credentials can pick existing names but cannot mint or manage business-wide names', async () => {
    const client = await freshClient('Agent Tag Picker');
    const name = unique('Existing For Agent');
    const tag = await addTag(client.id, name);
    const delegation = await delegationFor(client.id, 'tag_vocabulary');
    const standing = await standingCredential();
    for (const dispatch of [
      (command: Parameters<typeof send>[0]) => sendAsAgent(delegation, command),
      (command: Parameters<typeof send>[0]) => sendWithCredential(standing, command),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- exercise both authenticated surfaces
      expect(outcome(await dispatch(TAG.add(client.id, name)))).toEqual(OK);
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const before = await stored();
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await dispatch(TAG.add(client.id, unique('Agent Cannot Mint'))))).toEqual(
        DENIED,
      );
      for (const command of [rename(tag, unique('Agent Rename')), remove(tag)]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        expect(outcome(await dispatch(command))).toEqual({
          status: 403,
          code: 'DELEGATION_EXCLUDES_OPERATION',
        });
      }
      // oxlint-disable-next-line no-await-in-loop -- compare each credential's effects
      expect(await stored()).toEqual(before);
    }
  });

  it('a business-wide writer renames a tag on every client and deletes it from every client and the list', async () => {
    const a = await freshClient('Rename First');
    const b = await freshClient('Rename Second');
    const tag = await addTag(a.id, unique('Old Name'));
    expect(outcome(await send(TAG.link(b.id, tag)))).toEqual(OK);
    const name = unique('New Name');
    const operationId = randomUUID();
    const changed = await send(rename(tag, name), { operationId });
    expect(outcome(changed)).toEqual(OK);
    expect(changed.body['detail']).toEqual({
      tagRecordId: tag,
      oldRevision: 1,
      newRevision: 2,
      clientRecordIds: [a.id, b.id].toSorted(),
    });
    expect(await auditSubjects(operationId)).toEqual(
      [tag, a.id, b.id].toSorted().map((subject) => ({ subject })),
    );

    expect((await send(rename(tag, name), { operationId })).body).toEqual(changed.body);
    for (const client of [a, b]) {
      // oxlint-disable-next-line no-await-in-loop -- read each tagged client
      expect((await getRecord(client.id)).body['tags']).toEqual([{ recordId: tag, name }]);
    }
    const listed = (await listClientTags(harness.world.ada.token)).body['tags'];
    expect(listed).toContainEqual({ recordId: tag, name, revision: 2 });
    const before = await stored();
    expect(outcome(await send(remove(tag)))).toEqual({ status: 409, code: 'VERSION_STALE' });
    expect(await stored()).toEqual(before);
    const deletion = randomUUID();
    const deleted = await send(remove(tag, 2), { operationId: deletion });
    expect(outcome(deleted)).toEqual(OK);
    expect(deleted.body['detail']).toEqual({
      tagRecordId: tag,
      oldRevision: 2,
      newRevision: 3,
      clientRecordIds: [a.id, b.id].toSorted(),
    });
    expect(await auditSubjects(deletion)).toEqual(
      [tag, a.id, b.id].toSorted().map((subject) => ({ subject })),
    );

    expect((await send(remove(tag, 2), { operationId: deletion })).body).toEqual(deleted.body);
    expect(await tagRecord(tag)).toBeUndefined();
    expect(await tagsOf(a.id)).toEqual([]);
    expect(await tagsOf(b.id)).toEqual([]);
    expect(JSON.stringify((await listClientTags(harness.world.ada.token)).body)).not.toContain(tag);
    expect(outcome(await send(TAG.link(a.id, tag)))).toEqual({
      status: 404,
      code: 'CLIENT_TAG_NOT_FOUND',
    });
  });

  it('rename refuses invalid or duplicate names and stale revisions without changing records', async () => {
    const client = await freshClient('Validated Names');
    const tag = await addTag(client.id, unique('Original'));
    const taken = unique('Taken');
    await addTag(client.id, taken);
    const before = await stored();
    for (const name of ['', 'x'.repeat(41), 'Line\nbreak', 7]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await send(rename(tag, name)))).toEqual(INVALID);
    }
    expect(outcome(await send(rename(tag, taken.toUpperCase())))).toEqual(INVALID);
    expect(outcome(await send(rename(tag, unique('Stale'), 99)))).toEqual({
      status: 409,
      code: 'VERSION_STALE',
    });
    expect(await stored()).toEqual(before);
    const original = (await tagRecord(tag))?.data as { name: string };
    expect(outcome(await send(rename(tag, original.name.toUpperCase())))).toEqual(OK);
  });

  it('management cannot reach another business tag or a client record', async () => {
    const { world } = harness;
    const bravo = await freshClient('Foreign Tag Client', world.bea.token, 'bravo');
    const tag = await addTag(bravo.id, unique('Foreign Tag'), {
      token: world.bea.token,
      key: 'bravo',
    });
    const before = await stored();
    for (const id of [tag, bravo.id, randomUUID()]) {
      for (const command of [rename(id, unique('Foreign Rename')), remove(id)]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        expect(outcome(await send(command))).toEqual({ status: 404, code: 'CLIENT_TAG_NOT_FOUND' });
      }
    }
    expect(await stored()).toEqual(before);
  });
});
