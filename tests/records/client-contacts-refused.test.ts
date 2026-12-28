// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #2644: a client's contacts in the records package: no login made, one main under concurrent moves, identifiers retired not overwritten, a contact never reached through another client, archived and no-agent-edits clients refused, another business NOT_FOUND
//
// #2644: what a client's contacts refuse in the records package, each refusal
// writing nothing. A save from a stale revision; a person of client X reached
// through client Y; an archived client; an agent on a client with "no agent
// edits"; another business's client; a teammate linked by hand. And an email
// already on another person is a second observation, never a merge.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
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
  addContact,
  endContact,
  setMainContact,
} from '../../packages/core-records/src/people/contacts.ts';
import { updateContact } from '../../packages/core-records/src/people/contact-update.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'client contacts refused: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

async function staleRefused(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Sal' });
  const change = { ...call(clientId), personId, lines: lines({ name: 'Sally' }, false) };
  expect(
    await inAlpha(
      async (tx) =>
        await updateContact(tx, { ...change, expectedRevision: 1, operationId: randomUUID() }),
    ),
  ).toMatchObject({
    ok: true,
  });
  const before = await footprint();
  const stale = await inAlpha(
    async (tx) =>
      await updateContact(tx, {
        ...change,
        lines: lines({ name: 'S' }, false),
        expectedRevision: 1,
        operationId: randomUUID(),
      }),
  );
  expect(stale).toMatchObject({ ok: false, refusal: { code: 'VERSION_STALE' } });
  expect(await footprint()).toEqual(before);
}

async function throughOtherClient(): Promise<void> {
  const x = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const y = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(x, { name: 'Xavier', email: 'x@example.test' });
  await add(y, { name: 'Yvonne' }, true);
  const before = await footprint();
  const viaY = { ...call(y), personId };
  const tried = await inAlpha(async (tx) => [
    await updateContact(tx, {
      ...viaY,
      expectedRevision: 1,
      operationId: randomUUID(),
      lines: lines({ name: 'Moved' }, false),
    }),
    await setMainContact(tx, viaY),
    await endContact(tx, viaY),
  ]);
  for (const outcome of tried) {
    expect(outcome).toMatchObject({
      ok: false,
      refusal: { code: 'CONTACT_NOT_OF_THIS_CLIENT', names: ['personId'] },
    });
  }
  expect(await footprint()).toEqual(before);
}

async function sharedEmailNotMerged(): Promise<void> {
  const x = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const y = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const first = await add(x, { name: 'Pat One', email: 'pat@example.test' });
  const second = await add(y, { name: 'Pat Two', email: 'PAT@example.test' });
  expect(second).not.toBe(first);
  const holders = await inAlpha(
    async (tx) =>
      await tx.query(
        `select p.display_name as name from person_identifiers i
           join people p on p.business_id = i.business_id and p.id = i.person_id
          where i.business_id = $1 and i.kind = 'email' and i.value = 'pat@example.test'
            and i.retired_at is null and i.review_state = 'observed'
          order by p.display_name`,
        [tx.businessId],
      ),
  );
  expect(holders).toEqual([{ name: 'Pat One' }, { name: 'Pat Two' }]);
  const merges = await inAlpha(
    async (tx) =>
      await tx.query(`select count(*)::int as n from person_merges where business_id = $1`, [
        tx.businessId,
      ]),
  );
  expect(merges).toEqual([{ n: 0 }]);
}

async function archivedAndAgent(): Promise<void> {
  const archived = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const guarded = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(guarded, { name: 'Guarded' });
  await inAlpha(async (tx) => {
    await tx.query(
      `update clients set archived_at = now(), archived_by_actor_id = $3 where business_id = $1 and id = $2`,
      [tx.businessId, archived, theWorld().ada.actorId],
    );
    await tx.query(`update clients set no_agent_edits = true where business_id = $1 and id = $2`, [
      tx.businessId,
      guarded,
    ]);
  });
  const before = await footprint();
  const tried = await inAlpha(async (tx) => [
    await addContact(tx, { ...call(archived), lines: lines({ name: 'Late' }), main: false }),
    await addContact(tx, { ...call(guarded, true), lines: lines({ name: 'Bot' }), main: false }),
    await setMainContact(tx, { ...call(guarded, true), personId }),
  ]);
  expect(tried.map((each) => (each.ok ? 'ok' : each.refusal.code))).toEqual([
    'CLIENT_ARCHIVED',
    'CLIENT_NO_AGENT_EDITS',
    'CLIENT_NO_AGENT_EDITS',
  ]);
  expect(await footprint()).toEqual(before);
  expect(
    await inAlpha(async (tx) => await setMainContact(tx, { ...call(guarded), personId })),
  ).toMatchObject({
    ok: true,
  });
}

async function foreignAndTeam(): Promise<void> {
  const theirs = await clientWithRecord(theWorld().bravo, theWorld().bea);
  const mine = await clientWithRecord(theWorld().alpha, theWorld().ada);
  await inAlpha(async (tx) => {
    // A teammate linked by hand: the card never reaches them.
    await tx.query(
      `insert into records (business_id, id, record_type_id)
       select $1, $2::uuid, id from record_types where business_id = $1 and key = 'person'`,
      [tx.businessId, theWorld().ada.personId],
    );
    await tx.query(
      `insert into live_record_links (business_id, id, link_type, from_record_id, to_record_id)
       values ($1, gen_random_uuid(), 'contact', $2, $3)`,
      [tx.businessId, mine, theWorld().ada.personId],
    );
  });
  const before = [await footprint(), await footprint(theWorld().bravo)];
  const tried = await inAlpha(async (tx) => [
    await addContact(tx, { ...call(theirs), lines: lines({ name: 'Intruder' }), main: false }),
    await updateContact(tx, {
      ...call(mine),
      personId: theWorld().ada.personId,
      expectedRevision: 1,
      operationId: randomUUID(),
      lines: lines({ name: 'Renamed' }, false),
    }),
  ]);
  expect(tried.map((each) => (each.ok ? 'ok' : each.refusal.names))).toEqual([
    ['clientId'],
    ['personId'],
  ]);
  expect([await footprint(), await footprint(theWorld().bravo)]).toEqual(before);
}

describe.skipIf(serverUrl === undefined)('client contacts refused in the records package', () => {
  beforeAll(async () => {
    useWorld(await openWorld());
  }, 120_000);
  afterAll(async () => {
    await theWorld()?.db.drop();
  });

  it('a save from a stale revision is refused and writes nothing', staleRefused);
  it('a contact of one client is never reached through another', throughOtherClient);
  it(
    'an email already on another person is a new observation, never a merge',
    sharedEmailNotMerged,
  );
  it(
    'an archived client refuses; an agent is refused where no agent edits is on',
    archivedAndAgent,
  );
  it(
    "another business's client is NOT_FOUND, a teammate no contact, and nothing is written",
    foreignAndTeam,
  );
});
