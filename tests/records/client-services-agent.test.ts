// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: An agent adds and removes a client's services only inside its delegation for that client's record: another client, a task and another business's service are refused; no agent edits refuses delegations and standing credentials; an agent never makes a service; nothing is written on any refusal.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// An agent keeps a client's services only inside its delegation, as it keeps
// its contacts (owner question 8): a delegation minted for that client's
// record adds and removes its services, as the agent; one minted for another
// client, or for a task, is refused; a client with "no agent edits" on is
// refused whatever the delegation or standing credential says; and an agent
// never makes a service, which is the business's list, not a client's. Each
// refusal writes nothing. The first-client gate in front is
// `client-contacts-gate.test.ts`'s. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient, standingCredential } from './client-record-world.ts';
import {
  actionsOf,
  send,
  sendAsAgent,
  sendWithCredential,
} from './client-contacts-commands-world.ts';
import {
  LINK_COMMANDS,
  NO_SERVICE,
  SERVICE,
  linkService,
  makeService,
  servicesOf,
  stored,
} from './client-services-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
const OUT_OF_PURPOSE = { status: 403, code: 'DELEGATION_OUT_OF_PURPOSE' };

const unique = (name: string): string => `${name} ${randomUUID().slice(0, 6)}`;

describe.skipIf(serverUrl === undefined)("a client's services kept by an agent", () => {
  it('an agent inside its delegation for the client record adds and removes its services, as itself', async () => {
    const client = await freshClient('Delegated Services');
    const serviceId = await makeService(unique('Delegated SEO'));
    const credential = await delegationFor(client.id, 'services_inside');
    for (const [name, command] of LINK_COMMANDS(client.id, serviceId)) {
      // oxlint-disable-next-line no-await-in-loop -- in order: add, then remove
      expect(outcome(await sendAsAgent(credential, command)), name).toEqual(OK);
    }
    const agent = { outcome: 'applied', actor: harness.world.agent.actorId };
    expect(await actionsOf('record.link', client.id)).toEqual([agent]);
    expect(await actionsOf('record.unlink', client.id)).toEqual([agent]);
    expect(await servicesOf(client.id)).toEqual([]);
  });

  it('an agent outside its delegation (another client, or a task) is refused and nothing is written', async () => {
    const delegated = await freshClient('Their Services');
    const other = await freshClient('Not Their Services');
    const serviceId = await makeService(unique('Other Ads'));
    await linkService(other.id, serviceId);
    const task = await harness.freshTask('a task the agent works on');
    const forClient = await delegationFor(delegated.id, 'services_other');
    const forTask = await delegationFor(task.id, 'services_task');
    const before = await stored();
    for (const credential of [forClient, forTask]) {
      for (const [name, command] of LINK_COMMANDS(other.id, serviceId)) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        expect(outcome(await sendAsAgent(credential, command)), name).toEqual(OUT_OF_PURPOSE);
      }
    }
    expect(await stored()).toEqual(before);
  });

  it("another business's service through the delegated client is refused SERVICE_NOT_FOUND", async () => {
    const { world } = harness;
    const client = await freshClient('Agent Own Services');
    const foreign = await makeService(unique('Bravo Hosting'), {
      token: world.bea.token,
      key: 'bravo',
    });
    const credential = await delegationFor(client.id, 'services_foreign');
    const before = await stored();
    for (const [name, command] of LINK_COMMANDS(client.id, foreign)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await sendAsAgent(credential, command)), name).toEqual(NO_SERVICE);
    }
    expect(await stored()).toEqual(before);
  });

  it('a client with "no agent edits" on is refused CLIENT_NO_AGENT_EDITS, by delegation or standing credential', async () => {
    const client = await freshClient('Hands-off Services');
    const kept = await makeService(unique('Hands-off Kept'));
    const fresh = await makeService(unique('Hands-off Fresh'));
    await linkService(client.id, kept);
    const credential = await delegationFor(client.id, 'services_hands_off');
    const secret = await standingCredential();
    await harness.world.db.admin.execute(
      'update public.clients set no_agent_edits = true where id = $1',
      [client.id],
    );
    const before = await stored();
    for (const [name, command] of [
      ['record.link', SERVICE.link(client.id, fresh)] as const,
      ['record.unlink', SERVICE.unlink(client.id, kept)] as const,
    ]) {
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
    expect((await servicesOf(client.id)).map((row) => row.service)).toEqual([kept]);
  });

  it("a standing credential with record:write keeps an ordinary client's services, as client facts and contacts allow, and is refused an archived client or a foreign service", async () => {
    const { world } = harness;
    const open = await freshClient('Standing Open Services');
    const serviceId = await makeService(unique('Standing SEO'));
    const secret = await standingCredential();
    for (const [name, command] of LINK_COMMANDS(open.id, serviceId)) {
      // oxlint-disable-next-line no-await-in-loop -- in order: add, then remove
      expect(outcome(await sendWithCredential(secret, command)), name).toEqual(OK);
    }
    const [ada] = await actionsOf('record.link', open.id);
    expect(ada?.['actor']).not.toBe(world.ada.actorId);
    expect(await servicesOf(open.id)).toEqual([]);
    const archived = await freshClient('Standing Archived Services');
    await linkService(archived.id, serviceId);
    expect(outcome(await send(['/client/archive', { clientId: archived.id }]))).toEqual(OK);
    const foreign = await makeService(unique('Standing Bravo'), {
      token: world.bea.token,
      key: 'bravo',
    });
    const before = await stored();
    for (const [name, command] of LINK_COMMANDS(archived.id, serviceId)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await sendWithCredential(secret, command)), name).toEqual({
        status: 409,
        code: 'CLIENT_ARCHIVED',
      });
    }
    for (const [name, command] of LINK_COMMANDS(open.id, foreign)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await sendWithCredential(secret, command)), name).toEqual(NO_SERVICE);
    }
    expect(await stored()).toEqual(before);
  });

  it('an agent never makes a service, by delegation or with a standing credential, and learns no service name', async () => {
    const client = await freshClient('Agent Service Maker');
    const taken = unique('Taken Service');
    await makeService(taken);
    const credential = await delegationFor(client.id, 'services_no_create');
    const secret = await standingCredential();
    const before = await stored();
    // A new name, and one this business already has: the same refusal, before any name is read.
    for (const name of [unique('Agent Made Service'), taken]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const delegated = await sendAsAgent(credential, SERVICE.make(name));
      expect(delegated.status, `${name} delegated`).toBeGreaterThanOrEqual(400);
      expect(delegated.status, `${name} delegated`).toBeLessThan(500);
      expect(delegated.body['code'], `${name} delegated`).not.toBe('SERVICE_NAME_TAKEN');
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const standing = await sendWithCredential(secret, SERVICE.make(name));
      expect(outcome(standing), `${name} standing`).toEqual({
        status: 422,
        code: 'FIELD_VALUE_INVALID',
      });
    }
    expect(await stored()).toEqual(before);
  });
});
