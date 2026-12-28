// SPDX-License-Identifier: AGPL-3.0-only
//
// Whom a client's login is offered to once an enquiry has come (#3342): a new
// lead's own contact, and at a client that exists already the contact it had,
// whatever the enquiry said. `contactAddress` is what the offer, its second
// look under the lock and the seat all ask.

import { beforeAll, describe, expect, it } from 'vitest';
import { contactAddress } from '../../packages/core-commands/src/commands/client-login-rows.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { bodyOf, enquiry, filed, mountIntake, post, RECORDED } from './enquiry-intake-world.ts';

useClientsWorld();
beforeAll(async () => {
  if (serverUrl !== undefined) await mountIntake();
});

const contactsOf = async (recordId: string): Promise<readonly { readonly personId: string }[]> =>
  (await as('/record/get', { recordId })).body['contacts'] as { readonly personId: string }[];

/** Each contact of the client, and the address a login would be offered to. */
async function offered(clientId: string): Promise<readonly (readonly [string, unknown])[]> {
  const { db, alpha } = harness.world;
  const people = await contactsOf(clientId);
  return await db.app.withBusiness(
    alpha,
    async (tx) =>
      await Promise.all(
        people.map(
          async ({ personId }) => [personId, await contactAddress(tx, clientId, personId)] as const,
        ),
      ),
  );
}

describe.skipIf(serverUrl === undefined)('whom a login is offered to after an enquiry', () => {
  it('is the new lead’s own contact, at the address of its enquiry', async () => {
    const data = enquiry();
    expect(await post(bodyOf(data))).toEqual(RECORDED);
    const [row] = await filed(data['email']);
    expect(await offered(String(row?.client_id))).toEqual([[expect.any(String), data['email']]]);
  });

  it('stays who it was at a client that is there already, matched by name or by email', async () => {
    const first = enquiry();
    expect(await post(bodyOf(first))).toEqual(RECORDED);
    const [home] = await filed(first['email']);
    const clientId = String(home?.client_id);
    const before = await offered(clientId);
    const byName = enquiry({ business: first['business'] });
    const byEmail = enquiry({ email: first['email'], name: 'Somebody Else' });
    expect(await post(bodyOf(byName))).toEqual(RECORDED);
    expect(await post(bodyOf(byEmail))).toEqual(RECORDED);
    expect(await filed(byName['email'])).toMatchObject([{ client_id: clientId }]);
    expect(await filed(first['email'])).toHaveLength(2);
    expect(await offered(clientId)).toEqual(before);
    expect(before).toEqual([[expect.any(String), first['email']]]);
  });
});
