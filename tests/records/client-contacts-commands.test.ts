// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A client's contacts over the real application: a contact added with hand-entered addresses and no login, membership or grant; one main contact under concurrent moves; an email changed by observation with old and new value kept; removal keeps the person; a shared address never merges; every command repeat-safe on operationId.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A client's contacts kept over the real application (CS-7.10, CS-7.11,
// CR-24): a person added with their card and two hand-entered addresses and
// no way in; one main contact, moved and never doubled, even by two people at
// once; an email changed by observation, the old one kept and the change
// tracked with both values; a contact removed and the person kept; an address
// another person already has left for a person to decide, never merged; and
// every command safe to send twice. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { changesOf, freshClient } from './client-record-world.ts';
import {
  CONTACT,
  accessOf,
  actionsOf,
  addTo,
  identifiersOf,
  linksOf,
  revisionOf,
  send,
  stored,
} from './client-contacts-commands-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

const CARD = {
  name: 'Wren Okafor',
  job_title: 'Practice manager',
  email: 'wren@example.test',
  phone: '+61 400 000 101',
  role: 'Billing',
};

describe.skipIf(serverUrl === undefined)("a client's contacts", () => {
  it('a contact added with two hand-entered addresses is a person with a card and no way in', async () => {
    const client = await freshClient('Okafor Physio');
    const personId = await addTo(client.id, CARD, true);
    expect(await linksOf(client.id)).toEqual([
      { person: personId, role: 'Billing', main: true, live: true },
    ]);
    expect(await identifiersOf(personId)).toEqual([
      {
        kind: 'email',
        value: 'wren@example.test',
        source: 'entered_by_hand',
        state: 'observed',
        retired: false,
      },
      {
        kind: 'phone',
        value: '+61 400 000 101',
        source: 'entered_by_hand',
        state: 'observed',
        retired: false,
      },
    ]);
    const [person] = await harness.world.db.admin.execute<Record<string, unknown>>(
      `select p.display_name as name, r.data->>'job_title' as job, t.key as type
         from public.people p
         join public.records r on r.business_id = p.business_id and r.id = p.id
         join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
        where p.id = $1`,
      [personId],
    );
    expect(person).toEqual({ name: 'Wren Okafor', job: 'Practice manager', type: 'person' });
    expect(await accessOf(personId)).toEqual({ logins: 0, memberships: 0, actors: 0, grants: 0 });
    expect(await actionsOf('record.create', personId)).toEqual([
      { outcome: 'applied', actor: harness.world.ada.actorId },
    ]);
  });

  it('the main contact moves, and two people making two contacts main at once leave one', async () => {
    const client = await freshClient('Two Mains Dental');
    const first = await addTo(client.id, { name: 'Ola Main' }, true);
    const second = await addTo(client.id, { name: 'Ike Second' });
    const third = await addTo(client.id, { name: 'Uma Third' });
    expect(outcome(await send(CONTACT.main(client.id, second)))).toEqual(OK);
    expect((await linksOf(client.id)).map((link) => link.main)).toEqual([false, true, false]);
    const both = await Promise.all([
      send(CONTACT.main(client.id, first)),
      send(CONTACT.main(client.id, third)),
    ]);
    expect(both.map((answer) => outcome(answer))).toEqual([OK, OK]);
    const mains = (await linksOf(client.id)).filter((link) => link.main);
    expect(mains).toHaveLength(1);
    expect([first, third]).toContain(mains[0]?.person);
  });

  it('a changed email retires the old one and keeps it; the change holds the old and new value', async () => {
    const client = await freshClient('Moved Mail Optics');
    const personId = await addTo(client.id, CARD);
    const revision = await revisionOf(personId);
    const changed = await send(
      CONTACT.update(client.id, personId, revision, { email: 'wren.new@example.test' }),
    );
    expect(outcome(changed)).toEqual(OK);
    const emails = (await identifiersOf(personId)).filter((row) => row.kind === 'email');
    expect(emails.map(({ value, retired }) => ({ value, retired }))).toEqual([
      { value: 'wren@example.test', retired: true },
      { value: 'wren.new@example.test', retired: false },
    ]);
    expect(await changesOf(personId)).toEqual([
      {
        field_key: 'email',
        old_value: 'wren@example.test',
        new_value: 'wren.new@example.test',
        revision: revision + 1,
        actor: harness.world.ada.actorId,
      },
    ]);
    expect(await actionsOf('record.update', personId)).toEqual([
      { outcome: 'applied', actor: harness.world.ada.actorId },
    ]);
    // A stale revision is refused and writes nothing.
    const before = await stored();
    const stale = await send(CONTACT.update(client.id, personId, revision, { job_title: 'Owner' }));
    expect(outcome(stale)).toEqual({ status: 409, code: 'VERSION_STALE' });
    expect(await stored()).toEqual(before);
  });

  it('a removed contact ends its link and keeps the person and their addresses; it links back', async () => {
    const client = await freshClient('Kept History Vet');
    const personId = await addTo(client.id, CARD, true);
    const identifiers = await identifiersOf(personId);
    expect(outcome(await send(CONTACT.unlink(client.id, personId)))).toEqual(OK);
    expect(await linksOf(client.id)).toEqual([
      { person: personId, role: 'Billing', main: false, live: false },
    ]);
    expect(await identifiersOf(personId)).toEqual(identifiers);
    const [kept] = await harness.world.db.admin.execute<{ readonly n: number }>(
      'select count(*)::int as n from public.people where id = $1',
      [personId],
    );
    expect(kept?.n).toBe(1);
    expect(outcome(await send(CONTACT.link(client.id, personId)))).toEqual(OK);
    expect(await linksOf(client.id)).toEqual([
      { person: personId, role: 'Billing', main: false, live: false },
      { person: personId, role: 'Billing', main: false, live: true },
    ]);
  });

  it('an email another person already has is a second observation on this one, never a merge', async () => {
    const client = await freshClient('Shared Inbox Clinic');
    const one = await addTo(client.id, { name: 'Ari One', email: 'front.shared@example.test' });
    const two = await addTo(client.id, { name: 'Bo Two', email: 'front.shared@example.test' });
    expect(one).not.toBe(two);
    for (const personId of [one, two]) {
      // oxlint-disable-next-line no-await-in-loop -- two people, read alone
      const emails = await identifiersOf(personId);
      expect(emails.map(({ value, state }) => ({ value, state }))).toEqual([
        { value: 'front.shared@example.test', state: 'observed' },
      ]);
    }
    expect((await linksOf(client.id)).map((link) => link.person)).toEqual([one, two]);
  });

  it('every contact command sent twice under one operationId applies once', async () => {
    const client = await freshClient('Twice Sent Podiatry');
    const addId = randomUUID();
    const added = await send(CONTACT.add(client.id, { name: 'Cy Once' }), { operationId: addId });
    const again = await send(CONTACT.add(client.id, { name: 'Cy Once' }), { operationId: addId });
    expect(again.body).toEqual(added.body);
    const personId = String((added.body['detail'] as Record<string, unknown>)['personId']);
    expect(await linksOf(client.id)).toHaveLength(1);
    const revision = await revisionOf(personId);
    for (const command of [
      CONTACT.update(client.id, personId, revision, { job_title: 'Owner' }),
      CONTACT.main(client.id, personId),
      CONTACT.unlink(client.id, personId),
      CONTACT.link(client.id, personId),
    ]) {
      const operationId = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- each command, then its replay
      const first = await send(command, { operationId });
      expect(outcome(first), command[0]).toEqual(OK);
      // oxlint-disable-next-line no-await-in-loop -- the replay after its first
      const after = await stored();
      // oxlint-disable-next-line no-await-in-loop -- the replay answers as the first did
      const replay = await send(command, { operationId });
      expect(replay.body, command[0]).toEqual(first.body);
      // oxlint-disable-next-line no-await-in-loop -- and writes nothing
      expect(await stored(), command[0]).toEqual(after);
    }
  });

  it('a line Postgres cannot store is refused by name, never a server error', async () => {
    const client = await freshClient('Unstorable Lines Dental');
    const personId = await addTo(client.id, { name: 'Una Stored' });
    const revision = await revisionOf(personId);
    const before = await stored();
    for (const command of [
      CONTACT.add(client.id, { name: `A${String.fromCodePoint(0)}B` }),
      CONTACT.update(client.id, personId, revision, { job_title: 'Owner \uD800' }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const answer = await send(command);
      expect(outcome(answer), command[0]).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    }
    expect(await stored()).toEqual(before);
  });
});
