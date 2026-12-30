// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// #3964: a contact's card being saved and a batch resolving the same person's identifiers, each
// begun before the other, both finish. The batch has observed the address on the card and then
// reaches that person again through a merge; the save changes that same address. Without the
// business's identifier lock the save holds the person and waits for the address, the batch holds
// the address and waits for the person, and Postgres ends one of them. A save that carries no
// email or phone waits for no batch. Every name and address is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveIdentifier } from '../../packages/core-records/src/identity/identifier-resolution.ts';
import { updateContact } from '../../packages/core-records/src/people/contact-update.ts';
import {
  connect,
  type Database,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  add,
  call,
  clientWithRecord,
  inAlpha,
  lines,
  openWorld,
  theWorld,
  useWorld,
} from '../records/contacts-fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { deadlocksBroken, deadlocksPast, gate, waitingOn } from '../support/lock-waits.ts';
import { insertIdentifier, insertMerge, insertPerson } from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('contact save and batch: DATABASE_URL is unset, so nothing was proved.');
}

let second: Database;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  useWorld(await openWorld());
  second = connect(theWorld().db.appUrl);
}, 60_000);

afterAll(async () => {
  await second?.close();
  await theWorld()?.db.drop();
});

/** A client's contact with an address on their card, who absorbed the person `merged` names. */
async function contact() {
  const tag = randomUUID().slice(0, 8);
  const [old, next, merged] = ['old', 'next', 'merged'].map(
    (word) => `${word}-${tag}@example.test`,
  );
  if (old === undefined || next === undefined || merged === undefined) throw new Error('no names');
  const clientId = await clientWithRecord(theWorld().alpha, theWorld().ada);
  const personId = await add(clientId, { name: 'Robin Example', email: old });
  await inAlpha(async (tx) => {
    const absorbed = await insertPerson(tx, 'Robin, seen elsewhere');
    await insertIdentifier(tx, absorbed, merged, 'crm');
    await insertMerge(tx, personId, absorbed, theWorld().ada.actorId);
  });
  return { clientId, personId, old, next, merged };
}
type Contact = Awaited<ReturnType<typeof contact>>;

const save = async (tx: TenantQuery, who: Contact, sent: Record<string, unknown>) =>
  await updateContact(tx, {
    ...call(who.clientId),
    personId: who.personId,
    expectedRevision: 1,
    operationId: randomUUID(),
    lines: lines(sent, false),
  });

/** One address resolved; it must reach the contact. */
async function reaches(tx: TenantQuery, who: Contact, value: string): Promise<void> {
  const found = await resolveIdentifier(tx, { kind: 'email', value, sourceSystem: 'import' });
  expect(found).toMatchObject({ outcome: 'attached', personId: who.personId });
}

/** The contact's addresses, and whether each is retired. */
const addresses = async (who: Contact) =>
  await inAlpha(
    async (tx) =>
      await tx.query<{ readonly value: string; readonly retired: boolean }>(
        `select value, retired_at is not null as retired from person_identifiers
          where business_id = $1 and person_id = $2 order by value`,
        [tx.businessId, who.personId],
      ),
  );

/** After both: the new and the merged address live, and the old one retired or not. */
const after = (who: Contact, oldRetired: boolean) =>
  [
    { value: who.merged, retired: false },
    { value: who.next, retired: false },
    { value: who.old, retired: oldRetired },
  ].toSorted((a, b) => (a.value < b.value ? -1 : 1));

const endings = (results: readonly PromiseSettledResult<unknown>[]): readonly string[] =>
  results.map((each) => (each.status === 'fulfilled' ? 'finished' : String(each.reason)));

describe.skipIf(serverUrl === undefined)('a contact save beside a resolving batch', () => {
  it('begun after the batch, waits for it, and both finish', async () => {
    const who = await contact();
    const broken = await deadlocksBroken(theWorld().db.admin);
    const observed = gate();
    const goOn = gate();
    const batch = theWorld().db.app.withBusiness(theWorld().alpha, async (tx) => {
      await reaches(tx, who, who.old);
      observed.release();
      await goOn.promise;
      await reaches(tx, who, who.merged);
    });
    await Promise.race([observed.promise, batch]);
    const saving = second.withBusiness(
      theWorld().alpha as never,
      async (tx) => await save(tx, who, { email: who.next }),
    );
    // Parked on whichever lock stops it: the identifier lock, or without it the address's row.
    const parked = Promise.any([
      waitingOn(theWorld().db.admin, 'advisory', 'pg_advisory_xact_lock'),
      waitingOn(theWorld().db.admin, 'transactionid', 'person_identifiers'),
    ]);
    try {
      await parked;
    } finally {
      goOn.release();
    }
    const results = await Promise.allSettled([batch, saving]);
    expect(endings(results)).toEqual(['finished', 'finished']);
    expect(results[1]).toMatchObject({ value: { ok: true, revision: 2 } });
    expect(await deadlocksPast(theWorld().db.admin, broken)).toBe(broken);
    // The batch saw the old address last, so it is no longer the card's to retire.
    expect(await addresses(who)).toEqual(after(who, false));
  }, 30_000);

  it('begun before the batch, holds it back until the save has ended, and both finish', async () => {
    const who = await contact();
    const written = gate();
    const goOn = gate();
    const saving = theWorld().db.app.withBusiness(theWorld().alpha, async (tx) => {
      const done = await save(tx, who, { email: who.next });
      written.release();
      await goOn.promise;
      return done;
    });
    await Promise.race([written.promise, saving]);
    const batch = second.withBusiness(theWorld().alpha as never, async (tx) => {
      await reaches(tx, who, who.merged);
      await reaches(tx, who, who.next);
    });
    try {
      await waitingOn(theWorld().db.admin, 'advisory', 'pg_advisory_xact_lock_shared');
    } finally {
      goOn.release();
    }
    const results = await Promise.allSettled([saving, batch]);
    expect(endings(results)).toEqual(['finished', 'finished']);
    expect(await addresses(who)).toEqual(after(who, true));
  }, 30_000);

  it('without an email or a phone, waits for no batch', async () => {
    const who = await contact();
    const observed = gate();
    const goOn = gate();
    const batch = theWorld().db.app.withBusiness(theWorld().alpha, async (tx) => {
      await reaches(tx, who, who.old);
      observed.release();
      await goOn.promise;
    });
    await Promise.race([observed.promise, batch]);
    try {
      const done = await second.withBusiness(theWorld().alpha as never, async (tx) => {
        await tx.query("set local lock_timeout = '2s'");
        return await save(tx, who, { job_title: 'Office manager' });
      });
      expect(done).toMatchObject({ ok: true, revision: 2 });
    } finally {
      goOn.release();
      await batch;
    }
  }, 30_000);
});
