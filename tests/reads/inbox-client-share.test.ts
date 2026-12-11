// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkItem } from '../../packages/core-custody/src/broker-email.ts';
import { readTaskTrace } from '../../packages/core-runtime/src/trace-read.ts';
import { shareRecord } from '../../packages/core-records/src/authority/shares.ts';
import { issueGrant } from '../../packages/core-records/src/authority/grants.ts';
import { taskAccess } from '../../packages/core-records/src/inbox/access.ts';
import { raiseInboxItem, readInboxItems } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { enrol, grantTo } from '../commands/fixture.ts';
import { clearingWorld, ok } from '../commands/inbox-clearing-world.ts';
import {
  insertActor,
  insertLogin,
  insertMapping,
  insertMembership,
  insertPerson,
} from '../identity/fixture.ts';
import { seenBy } from '../../packages/core-records/src/inbox/mentions.ts';
import { tokenFor } from '../api/fixture.ts';

// eslint-disable-next-line max-lines-per-function -- one database world and its boundary cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('client inbox task shares', () => {
  const w = clearingWorld('inboxshares');

  async function fixture(role = 'external', actorGrant = false) {
    const client = randomUUID();
    const reader = await enrol(w.fixture.db.app, w.fixture.business, 'Client inbox reader');
    const task = await w.task('Unshared inbox marker', client);
    const factId = randomUUID();
    await w.fixture.db.admin.execute(
      'update public.memberships set role_key = $2 where person_id = $1',
      [reader.personId, role],
    );
    const item = await w.fixture.db.app.withBusiness(w.fixture.business, async (tx) => {
      const granted = await issueGrant(tx, [], {
        subject: {
          kind: actorGrant ? 'actor' : 'person',
          id: actorGrant ? reader.actorId : reader.personId,
        },
        collection: 'task',
        action: 'read',
        scope: { kind: 'party', id: client },
        parentGrantId: null,
        grantedByActorId: w.fixture.member.actorId,
      });
      expect(granted.ok).toBe(true);
      await grantTo(tx, reader, 'read', undefined, false, 'operations');
      return await raiseInboxItem(tx, {
        recipientPersonId: reader.personId,
        subjectRecordId: task.id,
        reason: 'mention',
        fact: { kind: 'record', id: factId },
      });
    });
    return { reader, client, task, factId, item, token: await tokenFor(reader.presented.subject) };
  }

  async function access(f: Awaited<ReturnType<typeof fixture>>) {
    return await w.fixture.db.app.withBusiness(w.fixture.business, async (tx) => ({
      task: await taskAccess(tx, f.reader.personId, f.task.id),
      mail: await checkItem(tx, f.item),
      trace: await readTaskTrace(tx, f.task.id, f.reader.personId),
    }));
  }

  async function noAttention(item: string) {
    expect(
      await w.fixture.db.admin.execute('select 1 from public.inbox_attention where item_id = $1', [
        item,
      ]),
    ).toEqual([]);
  }

  it.each(['open', 'withdrawn'] as const)(
    'an external party grant reveals no %s task item or count',
    async (state) => {
      const f = await fixture();
      if (state === 'withdrawn')
        await w.fixture.db.admin.execute(
          "update public.inbox_items set work_state = 'withdrawn', closed_at = now() where id = $1",
          [f.item],
        );
      const listed = ok(await w.send('inbox.read', f.token));
      expect(listed.body['inbox']).toEqual([]);
      expect(ok(await w.send('inbox.count', f.token)).body['owed']).toBe(0);
      const internal = await w.fixture.db.app.withBusiness(w.fixture.business, (tx) =>
        readInboxItems(tx, f.reader.personId),
      );
      expect(internal.find((item) => item.id === f.item)?.access).toBe('withheld');
      const bodies = JSON.stringify([listed.body, internal]);
      for (const marker of [f.task.id, f.factId, 'Unshared inbox marker'])
        expect(bodies).not.toContain(marker);
    },
  );

  it('an external party grant cannot stamp an unshared task item or read its trace', async () => {
    const f = await fixture();
    const seen = await w.call('inbox.seen', { itemId: f.item }, f.token);
    const trace = await w.send('trace.read', f.token, { recordId: f.task.id });
    for (const answer of [seen, trace]) {
      expect(answer.status).toBe(404);
      expect(answer.body['code']).toBe('NOT_FOUND');
      for (const marker of [f.task.id, f.factId, f.item, 'Unshared inbox marker'])
        expect(JSON.stringify(answer.body)).not.toContain(marker);
    }
    await noAttention(f.item);
    expect(await access(f)).toMatchObject({
      task: 'withheld',
      mail: 'ITEM_WITHHELD',
      trace: null,
    });
  });

  it('an explicit share restores only that task and the recipient can stamp only their own item', async () => {
    const f = await fixture();
    const other = await w.task('Another client task marker', f.client);
    const ids = await w.fixture.db.app.withBusiness(w.fixture.business, async (tx) => {
      await grantTo(tx, w.fixture.member, 'share');
      expect(
        (
          await shareRecord(tx, w.fixture.member, {
            collection: 'task',
            recordId: f.task.id,
            personId: f.reader.personId,
          })
        ).ok,
      ).toBe(true);
      const ownOther = await raiseInboxItem(tx, {
        recipientPersonId: f.reader.personId,
        subjectRecordId: other.id,
        reason: 'mention',
        fact: { kind: 'record', id: randomUUID() },
      });
      const anotherPerson = await raiseInboxItem(tx, {
        recipientPersonId: w.reviewer.personId,
        subjectRecordId: f.task.id,
        reason: 'mention',
        fact: { kind: 'record', id: randomUUID() },
      });
      return { ownOther, anotherPerson };
    });
    expect(ok(await w.send('inbox.read', f.token)).body['inbox']).toMatchObject([
      { id: f.item, subjectRecordId: f.task.id, access: 'readable' },
    ]);
    expect(ok(await w.send('inbox.count', f.token)).body['owed']).toBe(1);
    expect(await access(f)).toMatchObject({
      task: 'readable',
      mail: 'NO_ADDRESS',
      trace: { spans: [], complete: true },
    });
    ok(await w.call('inbox.seen', { itemId: f.item }, f.token));
    for (const itemId of [ids.ownOther, ids.anotherPerson]) {
      // oxlint-disable-next-line no-await-in-loop
      expect((await w.call('inbox.seen', { itemId }, f.token)).body['code']).toBe('NOT_FOUND');
      // oxlint-disable-next-line no-await-in-loop
      await noAttention(itemId);
    }
    const foreign = await w.fixture.db.app.withBusiness(w.bravo, (tx) =>
      taskAccess(tx, f.reader.personId, f.task.id),
    );
    expect(foreign).not.toBe('readable');
    expect((await w.send('inbox.read', f.token, {}, 'bravo')).status).not.toBe(200);
  });

  it.each(['owner', 'admin', 'member'])(
    'active %s client scope keeps its own task readable',
    async (role) => {
      const f = await fixture(role);
      const other = await w.task('Other client marker', randomUUID());
      const otherItem = await w.fixture.db.app.withBusiness(w.fixture.business, (tx) =>
        raiseInboxItem(tx, {
          recipientPersonId: f.reader.personId,
          subjectRecordId: other.id,
          reason: 'mention',
          fact: { kind: 'record', id: randomUUID() },
        }),
      );
      expect(ok(await w.send('inbox.read', f.token)).body['inbox']).toMatchObject([{ id: f.item }]);
      expect(ok(await w.send('inbox.count', f.token)).body['owed']).toBe(1);
      expect(await access(f)).toMatchObject({
        task: 'readable',
        mail: 'NO_ADDRESS',
        trace: { spans: [] },
      });
      ok(await w.call('inbox.seen', { itemId: f.item }, f.token));
      expect((await w.call('inbox.seen', { itemId: otherItem }, f.token)).body['code']).toBe(
        'NOT_FOUND',
      );
      await noAttention(otherItem);
    },
  );

  it.each(['external', 'contractor', 'ended', 'inactive actor'])(
    '%s cannot use a client-scoped actor grant to read tasks',
    async (boundary) => {
      const f = await fixture(
        boundary === 'external' || boundary === 'contractor' ? boundary : 'member',
        true,
      );
      if (boundary === 'ended')
        await w.fixture.db.admin.execute(
          'update public.memberships set active = false, ended_at = now() where person_id = $1',
          [f.reader.personId],
        );
      if (boundary === 'inactive actor')
        await w.fixture.db.admin.execute(
          'update public.actors set active = false, deactivated_at = now() where id = $1',
          [f.reader.actorId],
        );
      expect(await access(f)).toMatchObject({
        task: 'withheld',
        mail: 'ITEM_WITHHELD',
        trace: null,
      });
      const rows = await w.fixture.db.app.withBusiness(w.fixture.business, (tx) =>
        readInboxItems(tx, f.reader.personId),
      );
      expect(rows.find((row) => row.id === f.item)?.access).toBe('withheld');
    },
  );

  it('an active staff actor grant reads its client task until the membership becomes external', async () => {
    const f = await fixture('member', true);
    expect(await access(f)).toMatchObject({
      task: 'readable',
      mail: 'NO_ADDRESS',
      trace: { spans: [] },
    });
    await w.fixture.db.admin.execute(
      "update public.memberships set role_key = 'external' where business_id = $1 and person_id = $2",
      [w.fixture.business, f.reader.personId],
    );
    expect(await access(f)).toMatchObject({ task: 'withheld', mail: 'ITEM_WITHHELD', trace: null });
  });

  it('a login with staff membership in another business remains external here', async () => {
    const f = await fixture();
    await w.fixture.db.app.withBusiness(w.bravo, async (tx) => {
      const personId = await insertPerson(tx, 'Foreign staff');
      const actorId = await insertActor(tx, personId);
      await insertMembership(tx, personId);
      await insertMapping(tx, await insertLogin(tx, f.reader.presented.subject), personId, actorId);
      await grantTo(tx, { ...f.reader, personId, actorId }, 'read');
    });
    expect(ok(await w.send('inbox.read', f.token, {}, 'bravo')).body['inbox']).toEqual([]);
    expect(await access(f)).toMatchObject({ task: 'withheld', mail: 'ITEM_WITHHELD', trace: null });
    expect(ok(await w.send('inbox.read', f.token)).body['inbox']).toEqual([]);
    expect((await w.call('inbox.seen', { itemId: f.item }, f.token)).body['code']).toBe(
      'NOT_FOUND',
    );
    await noAttention(f.item);
  });

  it('staff party history keeps a trashed task gone and discloses no task pointers', async () => {
    const f = await fixture('member');
    await w.fixture.db.admin.execute(
      "update public.inbox_items set work_state = 'withdrawn', closed_at = now() where id = $1",
      [f.item],
    );
    ok(await w.call('task.trash', { recordId: f.task.id, expectedRevision: f.task.rev }));
    const listed = ok(await w.send('inbox.read', f.token));
    expect(listed.body['inbox']).toMatchObject([{ id: f.item, access: 'gone', counted: false }]);
    expect(JSON.stringify(listed.body)).not.toContain(f.task.id);
    expect(JSON.stringify(listed.body)).not.toContain(f.factId);
  });

  it('client identity still names people of the same client without sharing their tasks', async () => {
    const f = await fixture();
    await w.fixture.db.app.withBusiness(w.fixture.business, async (tx) => {
      const same = await insertPerson(tx, 'Same client person');
      const other = await insertPerson(tx, 'Other client person');
      const sameActor = await insertActor(tx, same);
      const otherActor = await insertActor(tx, other);
      await grantTo(tx, { ...f.reader, personId: same, actorId: sameActor }, 'read', {
        kind: 'party',
        id: f.client,
      });
      await grantTo(tx, { ...f.reader, personId: other, actorId: otherActor }, 'read', {
        kind: 'party',
        id: randomUUID(),
      });
      expect(await seenBy(tx, f.reader.actorId, [same, other])).toEqual(new Set([same]));
    });
    expect(ok(await w.send('inbox.read', f.token)).body['inbox']).toEqual([]);
  });

  it('a staff role lost during an attention lock wait refuses the stamp and writes nothing', async () => {
    const f = await fixture('member');
    const other = await hold(
      w.fixture.db.appUrl,
      w.fixture.business,
      async (tx) => {
        await tx.query(
          'insert into public.inbox_attention (business_id, item_id, person_id) values ($1, $2, $3)',
          [tx.businessId, f.item, f.reader.personId],
        );
      },
      'rollback',
    );
    let stamping: ReturnType<typeof w.call> | undefined;
    try {
      stamping = w.call('inbox.seen', { itemId: f.item }, f.token);
      await waitingOn(w.fixture.db.admin, 'transactionid', 'insert into public.inbox_attention');
      await w.fixture.db.admin.execute(
        "update public.memberships set role_key = 'external' where person_id = $1",
        [f.reader.personId],
      );
    } finally {
      await other.letGo();
    }
    expect((await stamping)?.body['code']).toBe('NOT_FOUND');
    await noAttention(f.item);
  });
});
