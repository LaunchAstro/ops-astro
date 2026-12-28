// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #2644: a client's contacts in the records package: no login made, one main under concurrent moves, identifiers retired not overwritten, a contact never reached through another client, archived and no-agent-edits clients refused, another business NOT_FOUND
//
// #2644: a client's contacts in the records package, against a real database
// through the application role: what adding, moving the main mark, changing
// a card and removing do. Adding a contact makes a person, their card and
// identifiers and a link, and no login, membership, actor or grant. Two main
// moves at once on separate connections leave one main. A changed email
// retires the old one and keeps it. A removed contact's link ends and the
// person stays; only this same client links them back. The refusals are in
// client-contacts-refused.test.ts; the command seam's cases in tests/authority.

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
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import { endContact, setMainContact } from '../../packages/core-records/src/people/contacts.ts';
import { relinkContact } from '../../packages/core-records/src/people/contact-relink.ts';
import { updateContact } from '../../packages/core-records/src/people/contact-update.ts';
import { listContacts } from '../../packages/core-records/src/people/contact-reads.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'client contacts: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

async function addMakesNoLogin(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const sent = { name: 'Ruth Park', job_title: 'Office manager', role: 'Accounts' };
  const personId = await add(clientId, {
    ...sent,
    email: 'Ruth@Example.test',
    phone: '07 4771 1234',
  });
  const made = await inAlpha(
    async (tx) =>
      await tx.query(
        `select (select count(*)::int from records r join record_types t
                   on t.business_id = r.business_id and t.id = r.record_type_id
                  where r.business_id = $1 and r.id = $2 and t.key = 'person') as card,
                (select count(*)::int from person_identifiers where business_id = $1 and person_id = $2
                    and source_system = 'entered_by_hand' and review_state = 'observed') as observed,
                (select count(*)::int from actors where business_id = $1 and person_id = $2) +
                (select count(*)::int from memberships where business_id = $1 and person_id = $2) +
                (select count(*)::int from person_logins where business_id = $1 and person_id = $2) +
                (select count(*)::int from grants where business_id = $1 and subject_id = $2) as access`,
        [tx.businessId, personId],
      ),
  );
  expect(made).toEqual([{ card: 1, observed: 2, access: 0 }]);
  const [listed] = await inAlpha(async (tx) => await listContacts(tx, clientId));
  expect(listed).toMatchObject({ personId, name: 'Ruth Park', role: 'Accounts', isMain: false });
  expect(listed).toMatchObject({ email: 'Ruth@Example.test', phone: '07 4771 1234' });
  expect(listed?.lines.map((line) => [line.key, line.value])).toEqual([
    ['job_title', 'Office manager'],
    ['how_to_reach', null],
    ['photo', null],
  ]);
}

async function mainMoves(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const first = await add(clientId, { name: 'First' }, true);
  const second = await add(clientId, { name: 'Second' });
  const moved = await inAlpha(
    async (tx) => await setMainContact(tx, { ...call(clientId), personId: second }),
  );
  expect(moved).toEqual({ ok: true, changed: true });
  const listed = await inAlpha(async (tx) => await listContacts(tx, clientId));
  expect(listed.map((each) => [each.personId, each.isMain])).toEqual([
    [second, true],
    [first, false],
  ]);
}

/** Two moves at once on separate connections: the second waits on the client, then lands. */
/** Two moves at once on separate connections: the second waits on the client, then lands. */
async function mainMovesConcurrently(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const one = await add(clientId, { name: 'One' });
  const two = await add(clientId, { name: 'Two' });
  const holder = await hold(theWorld().db.appUrl, theWorld().alpha, async (tx) => {
    expect(await setMainContact(tx, { ...call(clientId), personId: one })).toMatchObject({
      ok: true,
    });
  });
  const racer = connect(theWorld().db.appUrl, { source: 'racer' });
  try {
    const racing = Promise.allSettled([
      racer.withBusiness(
        theWorld().alpha as never,
        async (tx) => await setMainContact(tx, { ...call(clientId), personId: two }),
      ),
    ]);
    await waitingOn(theWorld().db.admin, 'transactionid', 'from public.clients c');
    await holder.letGo();
    const [raced] = await racing;
    expect(raced).toMatchObject({ status: 'fulfilled', value: { ok: true, changed: true } });
  } finally {
    await holder.letGo().catch(() => null);
    await racer.close();
  }
  const listed = await inAlpha(async (tx) => await listContacts(tx, clientId));
  expect(listed.filter((each) => each.isMain).map((each) => each.personId)).toEqual([two]);
}

async function emailRetires(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Mo', email: 'mo.old@example.test' });
  const done = await inAlpha(
    async (tx) =>
      await updateContact(tx, {
        ...call(clientId),
        personId,
        expectedRevision: 1,
        operationId: randomUUID(),
        lines: lines({ email: 'mo.new@example.test', job_title: 'Owner' }, false),
      }),
  );
  expect(done).toEqual({
    ok: true,
    revision: 2,
    changed: [
      { key: 'email', from: 'mo.old@example.test', to: 'mo.new@example.test' },
      { key: 'job_title', from: null, to: 'Owner' },
    ],
  });
  const kept = await inAlpha(
    async (tx) =>
      await tx.query(
        `select value, retired_at is not null as retired, retired_by_actor_id::text as by
           from person_identifiers where business_id = $1 and person_id = $2 order by value`,
        [tx.businessId, personId],
      ),
  );
  expect(kept).toEqual([
    { value: 'mo.new@example.test', retired: false, by: null },
    { value: 'mo.old@example.test', retired: true, by: theWorld().ada.actorId },
  ]);
}

async function endKeepsPerson(): Promise<void> {
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(
    clientId,
    { name: 'Lee', email: 'lee@example.test', role: 'Buyer' },
    true,
  );
  const ended = await inAlpha(async (tx) => await endContact(tx, { ...call(clientId), personId }));
  expect(ended).toEqual({ ok: true, wasMain: true });
  expect(await inAlpha(async (tx) => await listContacts(tx, clientId))).toEqual([]);
  const kept = await inAlpha(
    async (tx) =>
      await tx.query(
        `select (select count(*)::int from people where business_id = $1 and id = $2) as person,
                (select count(*)::int from person_identifiers where business_id = $1 and person_id = $2
                    and retired_at is null) as live_ids`,
        [tx.businessId, personId],
      ),
  );
  expect(kept).toEqual([{ person: 1, live_ids: 1 }]);
  const back = await inAlpha(
    async (tx) => await relinkContact(tx, { ...call(clientId), personId, role: undefined }),
  );
  expect(back).toEqual({ ok: true, changed: true });
  const [listed] = await inAlpha(async (tx) => await listContacts(tx, clientId));
  expect(listed).toMatchObject({ personId, role: 'Buyer', isMain: false });
  const other = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const before = await footprint();
  const stranger = await inAlpha(
    async (tx) => await relinkContact(tx, { ...call(other), personId, role: null }),
  );
  expect(stranger).toMatchObject({
    ok: false,
    refusal: { code: 'CONTACT_NOT_OF_THIS_CLIENT', names: ['personId'] },
  });
  expect(await footprint()).toEqual(before);
}

describe.skipIf(serverUrl === undefined)('client contacts in the records package', () => {
  beforeAll(async () => {
    useWorld(await openWorld());
  }, 120_000);
  afterAll(async () => {
    await theWorld()?.db.drop();
  });

  it(
    'adds a contact as a person with a card and two hand-entered identifiers, and no login',
    addMakesNoLogin,
  );
  it('moves the main mark to another contact', mainMoves);
  it('two main moves at once leave one main: the later one', mainMovesConcurrently);
  it('a changed email retires the old address and keeps it', emailRetires);
  it(
    'removing ends the link and keeps the person; only this client links them back',
    endKeepsPerson,
  );
});
