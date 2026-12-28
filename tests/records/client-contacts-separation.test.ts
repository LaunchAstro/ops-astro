// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Person and client separation for contacts: no record:write, a client outside the caller's grants, a contact of one client through another (CONTACT_NOT_OF_THIS_CLIENT), another business's ids and an archived client are each refused with nothing written; a person linked to two clients is reached only through the one the caller holds; record.update of a client record is unchanged.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Who may reach a client's contacts (production variant: person and client
// separation). Each command asks the caller's `record:write` at the client
// it names, and the person it names must be a contact of that client, so a
// contact of one client is never reached through another, nor through a
// client of another business, nor once the client is archived. Each refusal
// leaves every person, record, link, identifier, field change, membership,
// grant and login of every business as it was. A client record goes through
// `record.update` exactly as it did before contacts. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { grantTo } from '../commands/fixture.ts';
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
import { freshClient, update } from './client-record-world.ts';
import {
  CONTACT,
  NOT_OF_THIS_CLIENT,
  PERSON_COMMANDS,
  addTo,
  linksOf,
  revisionOf,
  send,
  stored,
} from './client-contacts-commands-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
const NOT_GRANTED = { status: 403, code: 'SCOPE_NOT_GRANTED' };

/** Tia's `record:write` at one client alone. */
async function grantTiaAt(clientId: string): Promise<void> {
  await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
    await grantTo(tx, member(tia), 'write', { kind: 'party', id: clientId }, false, 'record');
  });
}

/** Each of the five commands on one client, the four naming a person naming `personId`. */
const everyCommand = (clientId: string, personId: string) =>
  [
    ['record.create', CONTACT.add(clientId, { name: 'Never Added' })] as const,
    ...PERSON_COMMANDS(clientId, personId),
  ] as const;

describe.skipIf(serverUrl === undefined)("who may reach a client's contacts", () => {
  it('a person without record:write is refused every contact command and nothing is written', async () => {
    const client = await freshClient('Keyless Contacts');
    const personId = await addTo(client.id, { name: 'Kit Keyless' });
    const before = await stored();
    for (const [name, command] of everyCommand(client.id, personId)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(command, { token: harness.world.mia.token });
      expect(outcome(refused), name).toEqual(NOT_GRANTED);
    }
    expect(await stored()).toEqual(before);
  });

  it("a client outside the caller's grants is refused every contact command; the granted one is not", async () => {
    const granted = await freshClient('Granted Contacts');
    const other = await freshClient('Ungranted Contacts');
    await grantTiaAt(granted.id);
    const theirs = await addTo(other.id, { name: 'Ren Other' });
    const before = await stored();
    for (const [name, command] of everyCommand(other.id, theirs)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(command, { token: tiaToken });
      expect(outcome(refused), name).toEqual(NOT_GRANTED);
    }
    expect(await stored()).toEqual(before);
    const mine = await addTo(granted.id, { name: 'Ida Granted' }, true, { token: tiaToken });
    expect(outcome(await send(CONTACT.unlink(granted.id, mine), { token: tiaToken }))).toEqual(OK);
  });

  it('a contact of one client through another is refused CONTACT_NOT_OF_THIS_CLIENT and nothing is written', async () => {
    const x = await freshClient('Client X');
    const y = await freshClient('Client Y');
    const ofX = await addTo(x.id, { name: 'Xia Contact' });
    await addTo(y.id, { name: 'Yan Contact' });
    // Ada holds record:write across the business, so only the link stops her;
    // Tia holds it at both clients.
    await grantTiaAt(x.id);
    await grantTiaAt(y.id);
    const before = await stored();
    for (const token of [harness.world.ada.token, tiaToken]) {
      for (const [name, command] of PERSON_COMMANDS(y.id, ofX)) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        const refused = await send(command, { token });
        expect(outcome(refused), name).toEqual(NOT_OF_THIS_CLIENT);
      }
    }
    expect(await stored()).toEqual(before);
  });

  it('a person who is no contact here (a teammate, a made-up id, the client itself) is refused alike', async () => {
    const client = await freshClient('Not A Contact Here');
    const before = await stored();
    for (const personId of [String(harness.world.mia.personId), randomUUID(), client.id]) {
      for (const [name, command] of PERSON_COMMANDS(client.id, personId)) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        const refused = await send(command);
        expect(outcome(refused), `${name} ${personId}`).toEqual(NOT_OF_THIS_CLIENT);
      }
    }
    expect(await stored()).toEqual(before);
  });

  it("another business's client and contact are refused, from either side, and nothing is written", async () => {
    const { world } = harness;
    const theirs = await freshClient('Bravo Contacts', world.bea.token, 'bravo');
    const theirPerson = await addTo(theirs.id, { name: 'Bex Bravo' }, false, {
      token: world.bea.token,
      key: 'bravo',
    });
    const ours = await freshClient('Alpha Contacts');
    const before = await stored();
    // Their client named in alpha: no client of this business.
    for (const [name, command] of everyCommand(theirs.id, theirPerson)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(command);
      expect(refused.status, name).toBeGreaterThanOrEqual(403);
      expect(refused.status, name).toBeLessThan(500);
    }
    // Their contact named through our own client: not a contact of it.
    for (const [name, command] of PERSON_COMMANDS(ours.id, theirPerson)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await send(command)), name).toEqual(NOT_OF_THIS_CLIENT);
    }
    // Alpha's owner in bravo's path: not a member there.
    const across = await send(CONTACT.add(theirs.id, { name: 'Never Added' }), { key: 'bravo' });
    expect(across.status).toBeGreaterThanOrEqual(401);
    expect(across.status).toBeLessThan(500);
    expect(await stored()).toEqual(before);
  });

  it('an archived client is refused CLIENT_ARCHIVED for every contact command and nothing is written', async () => {
    const client = await freshClient('Archived Contacts');
    const personId = await addTo(client.id, { name: 'Ash Archived' });
    const archived = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect(outcome(archived)).toEqual(OK);
    const before = await stored();
    for (const [name, command] of everyCommand(client.id, personId)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(command);
      expect(outcome(refused), name).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    }
    expect(await stored()).toEqual(before);
  });

  it('a person linked to two clients is reached through the one the caller holds, never the other', async () => {
    const held = await freshClient('Held Clinic');
    const unheld = await freshClient('Unheld Clinic');
    const personId = await addTo(held.id, { name: 'Dee Both' });
    // The same person a contact of the second client too.
    await harness.world.db.admin.execute(
      `insert into public.record_links (business_id, id, link_type, from_record_id, to_record_id)
       values ($1, gen_random_uuid(), 'contact', $2, $3)`,
      [harness.world.alpha, unheld.id, personId],
    );
    await grantTiaAt(held.id);
    const before = await stored();
    for (const [name, command] of PERSON_COMMANDS(unheld.id, personId)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(command, { token: tiaToken });
      expect(outcome(refused), name).toEqual(NOT_GRANTED);
    }
    expect(await stored()).toEqual(before);
    const revision = await revisionOf(personId);
    const through = await send(
      CONTACT.update(held.id, personId, revision, { job_title: 'Owner' }),
      {
        token: tiaToken,
      },
    );
    expect(outcome(through)).toEqual(OK);
    expect(outcome(await send(CONTACT.main(held.id, personId), { token: tiaToken }))).toEqual(OK);
    expect((await linksOf(unheld.id)).map((link) => link.main)).toEqual([false]);
  });

  it('a grant at one client never makes a client: record.create naming a client record makes a person only', async () => {
    const held = await freshClient('Grant Holder Clinic');
    await grantTiaAt(held.id);
    const before = await stored();
    const clientsBefore = await harness.world.db.admin.execute(
      'select count(*)::int as n from public.clients',
    );
    for (const type of ['client', 'task', undefined]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(
        [
          '/record/create',
          { type, clientRecordId: held.id, fields: { name: 'A client through a client' } },
        ],
        { token: tiaToken },
      );
      expect(outcome(refused), String(type)).toEqual({
        status: 422,
        code: 'FIELD_VALUE_INVALID',
      });
    }
    // Without a client named, the add is asked of the business, which Tia does not hold.
    const bare = await send(['/record/create', { type: 'client', fields: { name: 'Bare' } }], {
      token: tiaToken,
    });
    expect(outcome(bare)).toEqual(NOT_GRANTED);
    expect(await stored()).toEqual(before);
    expect(
      await harness.world.db.admin.execute('select count(*)::int as n from public.clients'),
    ).toEqual(clientsBefore);
  });

  it('record.update of a client record is as before: a contact field or a person is never reached by it', async () => {
    const client = await freshClient('Plain Client Record');
    const personId = await addTo(client.id, { name: 'Pat Person' });
    const before = await stored();
    // A person named as the record, with no client: not a client record.
    expect(outcome(await update(personId, 1, { job_title: 'Owner' }))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
    // The client record named through itself: not a contact of it.
    const self = await send(
      CONTACT.update(client.id, client.id, client.revision, { tier: 'Gold' }),
    );
    expect(outcome(self)).toEqual(NOT_OF_THIS_CLIENT);
    expect(await stored()).toEqual(before);
    expect(outcome(await update(client.id, client.revision, { tier: 'Gold' }))).toEqual(OK);
  });
});

describe.skipIf(serverUrl === undefined)(
  "isolation: two businesses, two clients, one grant each, each client's contacts",
  () => {
    it("each person keeps their own client's contacts and never reaches the other's", async () => {
      const { world } = harness;
      const alphaClient = await freshClient('Isolation Contacts Alpha');
      const bravoClient = await freshClient('Isolation Contacts Bravo', world.bea.token, 'bravo');
      await grantTiaAt(alphaClient.id);
      const bea = { token: world.bea.token, key: 'bravo' };
      const alphaPerson = await addTo(alphaClient.id, { name: 'Al Alpha' }, true, {
        token: tiaToken,
      });
      const bravoPerson = await addTo(bravoClient.id, { name: 'Bo Bravo' }, true, bea);
      const before = await stored();
      for (const [clientId, personId, caller] of [
        [bravoClient.id, bravoPerson, { token: tiaToken }],
        [bravoClient.id, bravoPerson, { token: tiaToken, key: 'bravo' }],
        [alphaClient.id, alphaPerson, bea],
        [alphaClient.id, alphaPerson, { ...bea, key: 'alpha' }],
      ] as const) {
        for (const [name, command] of everyCommand(clientId, personId)) {
          // oxlint-disable-next-line no-await-in-loop -- each crossing measured alone
          const crossed = await send(command, caller);
          expect(crossed.status, `${name} ${caller.key ?? 'alpha'}`).toBeGreaterThanOrEqual(401);
          expect(crossed.status, name).toBeLessThan(500);
        }
      }
      expect(await stored()).toEqual(before);
      expect(await linksOf(alphaClient.id)).toEqual([
        { person: alphaPerson, role: null, main: true, live: true },
      ]);
      expect(await linksOf(bravoClient.id)).toEqual([
        { person: bravoPerson, role: null, main: true, live: true },
      ]);
    });
  },
);
