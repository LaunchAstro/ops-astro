// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: a client's contacts at their edges: a teammate made while a card edit waits is refused once the lock comes; a teammate never listed; an address another source holds becomes the card's when typed; a trashed card not linked back; a link-back role checked by name before any lock
//
// A client's contacts at their edges, in the records package. A person who
// joins the team while a card edit waits for its lock is refused once the
// lock comes, with nothing changed; once the edit holds the person, joining
// the team waits for the edit to end. A teammate never shows on a client's
// contact list. An address already on the person from another source, typed
// on the card, is the card's address from then on. A person whose card is in
// the trash is not linked back. A role sent to link a person back is checked
// before anything is locked, and refused by name.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { insertMembership } from '../identity/fixture.ts';
import {
  add,
  call,
  clientWithRecord,
  footprint,
  inAlpha,
  lines,
  openWorld,
  theWorld,
  useWorld,
} from './contacts-fixture.ts';
import {
  endContact,
  listContacts,
  relinkContact,
  updateContact,
} from '../../packages/core-records/src/people/index.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'client contacts edge cases: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

const stored = async (personId: string): Promise<unknown> =>
  await inAlpha(
    async (tx) =>
      await tx.query(
        `select p.display_name, r.revision::int as revision
           from people p join records r on r.business_id = p.business_id and r.id = p.id
          where p.business_id = $1 and p.id = $2`,
        [tx.businessId, personId],
      ),
  );

async function joinedWhileWaiting(): Promise<void> {
  const { db, alpha } = theWorld();
  const clientId = await clientWithRecord(alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Before', email: 'before@example.test' });
  const holder = await hold(
    db.appUrl,
    alpha,
    async (tx) =>
      await tx.query(
        'select id from public.records where business_id = $1 and id = $2 for update',
        [tx.businessId, personId],
      ),
  );
  const writer = connect(db.appUrl);
  try {
    const change = lines({ name: 'Renamed', email: 'after@example.test' }, false);
    const changing = writer.withBusiness(
      alpha,
      async (tx) =>
        await updateContact(tx, {
          ...call(clientId),
          operationId: randomUUID(),
          personId,
          expectedRevision: 1,
          lines: change,
        }),
    );
    await waitingOn(db.admin, 'transactionid', 'from public.contact_link_lock(');
    await inAlpha(async (tx) => await insertMembership(tx, personId));
    const before = await footprint();
    await holder.letGo();
    expect(await changing).toMatchObject({
      ok: false,
      refusal: { code: 'CONTACT_NOT_OF_THIS_CLIENT' },
    });
    expect(await footprint()).toEqual(before);
    expect(await stored(personId)).toEqual([{ display_name: 'Before', revision: 1 }]);
  } finally {
    await holder.letGo();
    await writer.close();
  }
}

async function joinedWhileLinkBackWaits(): Promise<void> {
  const { db, alpha } = theWorld();
  const clientId = await clientWithRecord(alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Former' });
  await inAlpha(async (tx) => await endContact(tx, { ...call(clientId), personId }));
  const holder = await hold(
    db.appUrl,
    alpha,
    async (tx) =>
      await tx.query(
        'select id from public.records where business_id = $1 and id = $2 for update',
        [tx.businessId, personId],
      ),
  );
  const writer = connect(db.appUrl);
  try {
    const linking = writer.withBusiness(
      alpha,
      async (tx) => await relinkContact(tx, { ...call(clientId), personId, role: undefined }),
    );
    await waitingOn(db.admin, 'transactionid', 'public.contact_link_history');
    await inAlpha(async (tx) => await insertMembership(tx, personId));
    const before = await footprint();
    await holder.letGo();
    expect(await linking).toMatchObject({
      ok: false,
      refusal: { code: 'CONTACT_NOT_OF_THIS_CLIENT' },
    });
    expect(await footprint()).toEqual(before);
  } finally {
    await holder.letGo();
    await writer.close();
  }
}

const membershipsOf = async (personId: string): Promise<unknown> =>
  await inAlpha(
    async (tx) =>
      await tx.query(
        'select count(*)::int as memberships from memberships where business_id = $1 and person_id = $2',
        [tx.businessId, personId],
      ),
  );

async function joinWaitsForTheEdit(): Promise<void> {
  const { db, alpha } = theWorld();
  const clientId = await clientWithRecord(alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Before', email: 'before@example.test' });
  const holder = await hold(
    db.appUrl,
    alpha,
    async (tx) =>
      await tx.query(
        `select id from public.person_identifiers
        where business_id = $1 and person_id = $2 for update`,
        [tx.businessId, personId],
      ),
  );
  const writer = connect(db.appUrl);
  try {
    const change = lines({ name: 'Renamed', email: 'after@example.test' }, false);
    const changing = writer.withBusiness(
      alpha,
      async (tx) =>
        await updateContact(tx, {
          ...call(clientId),
          operationId: randomUUID(),
          personId,
          expectedRevision: 1,
          lines: change,
        }),
    );
    await waitingOn(db.admin, 'transactionid', 'update public.person_identifiers');
    const joining = inAlpha(async (tx) => await insertMembership(tx, personId));
    await waitingOn(db.admin, 'transactionid', 'insert into memberships');
    await holder.letGo();
    expect(await changing).toMatchObject({ ok: true, revision: 2 });
    await joining;
    expect(await stored(personId)).toEqual([{ display_name: 'Renamed', revision: 2 }]);
    expect(await membershipsOf(personId)).toEqual([{ memberships: 1 }]);
  } finally {
    await holder.letGo();
    await writer.close();
  }
}

async function teammateNotListed(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Team person', email: 'team@example.test' });
  const stays = await add(clientId, { name: 'Stays' });
  await inAlpha(async (tx) => await insertMembership(tx, personId));
  const listed = await inAlpha(async (tx) => await listContacts(tx, clientId));
  expect(listed.map((card) => card.personId)).toEqual([stays]);
}

async function otherSourceTyped(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Imported', email: 'first@example.test' });
  await inAlpha(
    async (tx) =>
      await tx.query(
        `insert into person_identifiers
         (business_id, id, person_id, kind, value, observed_value, source_system)
       values ($1, $2, $3, 'email', 'next@example.test', 'next@example.test', 'mail_import')`,
        [tx.businessId, randomUUID(), personId],
      ),
  );
  const change = lines({ email: 'next@example.test' }, false);
  const saved = await inAlpha(
    async (tx) =>
      await updateContact(tx, {
        ...call(clientId),
        operationId: randomUUID(),
        personId,
        expectedRevision: 1,
        lines: change,
      }),
  );
  expect(saved).toMatchObject({ ok: true, revision: 2 });
  const [card] = await inAlpha(async (tx) => await listContacts(tx, clientId));
  expect(card?.email).toBe('next@example.test');
}

async function trashedNotRelinked(): Promise<void> {
  const { ada } = theWorld();
  const clientId = await clientWithRecord(theWorld().alpha, ada);
  const personId = await add(clientId, { name: 'Trashed' });
  await inAlpha(async (tx) => await endContact(tx, { ...call(clientId), personId }));
  await inAlpha(
    async (tx) =>
      await tx.query(
        `update records set deleted_at = now(), deleted_by_actor_id = $3, trash_batch_id = $4
        where business_id = $1 and id = $2`,
        [tx.businessId, personId, ada.actorId, randomUUID()],
      ),
  );
  const before = await footprint();
  const linked = await inAlpha(
    async (tx) => await relinkContact(tx, { ...call(clientId), personId, role: undefined }),
  );
  expect(linked).toMatchObject({ ok: false, refusal: { code: 'CONTACT_NOT_OF_THIS_CLIENT' } });
  expect(await footprint()).toEqual(before);
}

async function relinkRoleChecked(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Role' });
  await inAlpha(async (tx) => await endContact(tx, { ...call(clientId), personId }));
  const before = await footprint();
  const linked = await inAlpha(
    async (tx) => await relinkContact(tx, { ...call(clientId), personId, role: 'x'.repeat(81) }),
  );
  expect(linked).toMatchObject({
    ok: false,
    refusal: { code: 'FIELD_VALUE_INVALID', names: ['role'] },
  });
  expect(await footprint()).toEqual(before);
}

describe.skipIf(serverUrl === undefined)('client contacts at their edges', () => {
  beforeAll(async () => {
    useWorld(await openWorld());
  }, 120_000);
  afterAll(async () => {
    await theWorld()?.db.drop();
  });

  it(
    'a person who joins the team while a card edit waits is refused once the lock comes',
    joinedWhileWaiting,
  );
  it(
    'a person cannot join the team while a card edit holds them: the join waits for the edit',
    joinWaitsForTheEdit,
  );
  it(
    'a person who joins the team while a link back waits is refused once the lock comes',
    joinedWhileLinkBackWaits,
  );
  it("a teammate never shows on a client's contact list", teammateNotListed);
  it("an address another source holds, typed on the card, is the card's address", otherSourceTyped);
  it('a person whose card is in the trash is not linked back', trashedNotRelinked);
  it('a role sent to link a person back is checked by name before any lock', relinkRoleChecked);
});
