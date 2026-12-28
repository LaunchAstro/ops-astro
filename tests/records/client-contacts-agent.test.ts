// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: An agent keeps a client's contacts only inside its delegation for that client's record: another client, a task, the other client of a two-client contact and a contact of another client are refused; no agent edits refuses delegations and standing credentials; an agent never creates a client; nothing is written on any refusal.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// An agent keeps a client's contacts only inside its delegation (owner
// question 8, answered yes): a delegation minted for that client's record
// reaches its contacts, and the write is the agent's; one minted for another
// client, or for a task, is refused, and so is the client a person is also a
// contact of when the delegation is for the other; a client with "no agent
// edits" on is refused whatever the delegation or standing credential says;
// an agent never creates a client. Each refusal writes nothing. The
// first-client gate in front is `client-contacts-gate.test.ts`'s, on a world
// of its own. Every name is made up.

import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient, standingCredential } from './client-record-world.ts';
import {
  CONTACT,
  PERSON_COMMANDS,
  accessOf,
  actionsOf,
  addTo,
  linksOf,
  personIdOf,
  revisionOf,
  sendAsAgent,
  sendWithCredential,
  stored,
} from './client-contacts-commands-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
const OUT_OF_PURPOSE = { status: 403, code: 'DELEGATION_OUT_OF_PURPOSE' };

/** How many clients the database holds, in every business. */
const clients = async () =>
  await harness.world.db.admin.execute('select count(*)::int as n from public.clients');

describe.skipIf(serverUrl === undefined)("a client's contacts kept by an agent", () => {
  it('an agent inside its delegation for the client record keeps its contacts, as itself', async () => {
    const client = await freshClient('Delegated Contacts');
    const credential = await delegationFor(client.id, 'contacts_inside');
    const added = await sendAsAgent(credential, CONTACT.add(client.id, { name: 'Ana Agent' }));
    expect(outcome(added)).toEqual(OK);
    const personId = personIdOf(added);
    expect(await accessOf(personId)).toEqual({ logins: 0, memberships: 0, actors: 0, grants: 0 });
    const revision = await revisionOf(personId);
    for (const command of [
      CONTACT.update(client.id, personId, revision, { job_title: 'Owner' }),
      CONTACT.main(client.id, personId),
      CONTACT.unlink(client.id, personId),
      CONTACT.link(client.id, personId),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- in order: each builds on the last
      expect(outcome(await sendAsAgent(credential, command)), command[0]).toEqual(OK);
    }
    const agent = harness.world.agent.actorId;
    expect(await actionsOf('record.create', personId)).toEqual([
      { outcome: 'applied', actor: agent },
    ]);
    expect(await actionsOf('record.update', personId)).toEqual([
      { outcome: 'applied', actor: agent },
    ]);
  });

  it('an agent outside its delegation (another client, or a task) is refused and nothing is written', async () => {
    const delegated = await freshClient('Their Contacts');
    const other = await freshClient('Not Their Contacts');
    const personId = await addTo(other.id, { name: 'Oli Other' });
    const task = await harness.freshTask('a task the agent works on');
    const forClient = await delegationFor(delegated.id, 'contacts_other');
    const forTask = await delegationFor(task.id, 'contacts_task');
    const before = await stored();
    for (const credential of [forClient, forTask]) {
      for (const [name, command] of [
        ['record.create', CONTACT.add(other.id, { name: 'Never Added' })] as const,
        ...PERSON_COMMANDS(other.id, personId),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        expect(outcome(await sendAsAgent(credential, command)), name).toEqual(OUT_OF_PURPOSE);
      }
    }
    expect(await stored()).toEqual(before);
  });

  it('an agent delegated on one of the two clients a person is a contact of is refused through the other', async () => {
    const mine = await freshClient('Agent Held Clinic');
    const notMine = await freshClient('Agent Unheld Clinic');
    const personId = await addTo(mine.id, { name: 'Dex Both' });
    await harness.world.db.admin.execute(
      `insert into public.record_links (business_id, id, link_type, from_record_id, to_record_id)
       values ($1, gen_random_uuid(), 'contact', $2, $3)`,
      [harness.world.alpha, notMine.id, personId],
    );
    const credential = await delegationFor(mine.id, 'contacts_two_clients');
    const before = await stored();
    for (const [name, command] of PERSON_COMMANDS(notMine.id, personId)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await sendAsAgent(credential, command)), name).toEqual(OUT_OF_PURPOSE);
    }
    expect(await stored()).toEqual(before);
    const revision = await revisionOf(personId);
    const through = await sendAsAgent(
      credential,
      CONTACT.update(mine.id, personId, revision, { job_title: 'Owner' }),
    );
    expect(outcome(through)).toEqual(OK);
  });

  it('a contact of another client through the delegated one is refused CONTACT_NOT_OF_THIS_CLIENT', async () => {
    const mine = await freshClient('Agent Own Clinic');
    const other = await freshClient('Agent Other Clinic');
    const ofOther = await addTo(other.id, { name: 'Ova Other' });
    const credential = await delegationFor(mine.id, 'contacts_through');
    const before = await stored();
    for (const [name, command] of PERSON_COMMANDS(mine.id, ofOther)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await sendAsAgent(credential, command)), name).toEqual({
        status: 404,
        code: 'CONTACT_NOT_OF_THIS_CLIENT',
      });
    }
    expect(await stored()).toEqual(before);
  });

  it('a client with "no agent edits" on is refused CLIENT_NO_AGENT_EDITS, by delegation or standing credential', async () => {
    const client = await freshClient('Hands-off Contacts');
    const personId = await addTo(client.id, { name: 'Hal Handsoff' });
    const credential = await delegationFor(client.id, 'contacts_hands_off');
    const secret = await standingCredential();
    await harness.world.db.admin.execute(
      'update public.clients set no_agent_edits = true where id = $1',
      [client.id],
    );
    const before = await stored();
    const commands = [
      ['record.create', CONTACT.add(client.id, { name: 'Never Added' })] as const,
      ...PERSON_COMMANDS(client.id, personId),
    ];
    for (const [name, command] of commands) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const delegated = await sendAsAgent(credential, command);
      expect(outcome(delegated), `${name} delegated`).toEqual({
        status: 403,
        code: 'CLIENT_NO_AGENT_EDITS',
      });
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const standing = await sendWithCredential(secret, command);
      expect(outcome(standing), `${name} standing`).toEqual({
        status: 403,
        code: 'CLIENT_NO_AGENT_EDITS',
      });
    }
    expect(await stored()).toEqual(before);
    expect(await linksOf(client.id)).toHaveLength(1);
  });

  it('an agent never creates a client through record.create, whatever its delegation', async () => {
    const client = await freshClient('Agent Purpose Clinic');
    const credential = await delegationFor(client.id, 'contacts_no_client_create');
    const before = await stored();
    const refused = await sendAsAgent(credential, [
      '/record/create',
      { type: 'client', fields: { name: 'Agent Made Client' } },
    ]);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(await stored()).toEqual(before);
  });

  it('an agent never creates a client through record.create with a standing credential, and learns no client name', async () => {
    const taken = await freshClient('Standing Name Clinic');
    const [row] = await harness.world.db.admin.execute<{ readonly name: string }>(
      'select name from public.clients where id = $1',
      [taken.id],
    );
    const secret = await standingCredential();
    const before = [await stored(), await clients()];
    // A new name, and one this business already has: the same refusal, before any name is read.
    for (const name of ['Standing Made Client', String(row?.name)]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await sendWithCredential(secret, [
        '/record/create',
        { type: 'client', fields: { name } },
      ]);
      expect(outcome(refused), name).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    }
    expect([await stored(), await clients()]).toEqual(before);
  });
});
