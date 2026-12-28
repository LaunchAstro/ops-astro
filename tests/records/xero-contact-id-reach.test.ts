// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Who reads a client's Xero contact id (#2643, director's answer 01:30:53Z): an internal team reader whose grant reaches the client sees it with no billing key; agents (delegated or standing), a client login, an outside party and a member outside the client get nothing, and no refused answer carries the ContactID.
/* eslint-disable max-lines-per-function -- one reach proof, its readers in order */
//
// #2643, the director's answer of 01:30:53Z on who reads a client's Xero
// ContactID: `record.get` carries `externalIds` to an internal team reader
// (owner, admin, member) whose grant reaches the client, with any key, a
// billing key or none. Nobody else reads it. An agent never does, under a
// delegation for the client or a standing credential, since the read is never
// an agent's. A client login and an outside party are told NOT_FOUND even
// when a grant names the client. A member whose grants reach another client
// only is told NOT_FOUND. No refused answer carries the ContactID. Every name
// and id is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { agentPath, bearer, call, serverUrl, type Answer } from '../acceptance/world.ts';
import {
  clientToken,
  harness,
  member,
  outcome,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import {
  delegationFor,
  freshClient,
  getRecord,
  standingCredential,
} from './client-record-world.ts';
import { atClient, billingHolder, contactId, setXero, xeroOf } from './xero-contact-id-world.ts';

useClientsWorld();

const NOT_FOUND = { status: 404, code: 'NOT_FOUND' };

/** A fresh person of alpha holding `task:read` at `clientId` only, with `roleKey` as its membership. */
async function readerAt(clientId: string, name: string, roleKey = 'member'): Promise<string> {
  const { world } = harness;
  const person: Member = await enrol(
    world.db.app,
    world.alpha,
    `${name}_${randomUUID().slice(0, 6)}`,
  );
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await grantTo(tx, member(person), 'read', atClient(clientId), false, 'task');
    await tx.query(
      'update public.memberships set role_key = $3 where business_id = $1 and person_id = $2',
      [world.alpha, person.personId, roleKey],
    );
  });
  return await tokenFor(person.presented.subject);
}

/** `record.get` on the agent path: under a delegation when `delegation` is set, else the bare secret. */
const agentGet = async (recordId: string, secret: string, delegation?: string): Promise<Answer> =>
  await call(
    harness.world.api,
    agentPath('alpha', '/record/get'),
    { recordId },
    delegation === undefined
      ? bearer(secret)
      : { ...bearer(secret), [DELEGATION_HEADER]: delegation },
  );

describe.skipIf(serverUrl === undefined)('who reads a client’s Xero contact id', () => {
  it('an internal team reader whose grant reaches the client sees it, with no billing key', async () => {
    const client = await freshClient('Reach Clinic');
    const paste = contactId();
    const tess = await billingHolder(harness.world.alpha, 'tess', atClient(client.id));
    expect(outcome(await setXero(client.id, paste, { token: tess.token }))).toEqual({
      status: 200,
      code: 'ok',
    });
    const mia = await readerAt(client.id, 'mia_reader');
    const seen = await xeroOf(client.id, mia);
    expect(seen.map(({ system, sourceId, verified }) => ({ system, sourceId, verified }))).toEqual([
      { system: 'xero', sourceId: paste.toLowerCase(), verified: false },
    ]);
  });

  it('nobody else reads it: agents, a client login, an outside party, a member outside the client', async () => {
    const client = await freshClient('Kept Clinic');
    const elsewhere = await freshClient('Other Clinic');
    const paste = contactId();
    const tess = await billingHolder(harness.world.alpha, 'tess', atClient(client.id));
    expect(outcome(await setXero(client.id, paste, { token: tess.token }))).toEqual({
      status: 200,
      code: 'ok',
    });
    const agent = harness.world.agent.token;
    const refused: readonly (readonly [string, Answer])[] = [
      [
        'an agent under a record:write delegation for the client',
        await agentGet(client.id, agent, await delegationFor(client.id, 'xero_reach_read')),
      ],
      [
        'an agent under a standing credential',
        await agentGet(client.id, await standingCredential()),
      ],
      [
        'a client login holding a grant at the client',
        await getRecord(client.id, await readerAt(client.id, 'cleo_login', 'client')),
      ],
      [
        'an outside party holding a grant at the client',
        await getRecord(client.id, await readerAt(client.id, 'otto_outside', 'external')),
      ],
      ['an outside party sharing one task', await getRecord(client.id, clientToken)],
      [
        'a member whose grant reaches another client only',
        await getRecord(client.id, await readerAt(elsewhere.id, 'max_elsewhere')),
      ],
    ];
    for (const [who, answer] of refused) {
      expect(JSON.stringify(answer.body), who).not.toContain(paste.toLowerCase());
      expect(answer.body['record'], who).toBeUndefined();
      if (who.startsWith('an agent')) expect(outcome(answer).status, who).toBe(403);
      else expect(outcome(answer), who).toEqual(NOT_FOUND);
    }
  });
});
