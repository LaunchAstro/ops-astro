// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Client and business separation for services: no record:write, a client outside the caller's grants, another business's service (SERVICE_NOT_FOUND) or client, and an archived client are each refused with nothing written; a grant at a client makes no service; two businesses, two clients, one grant each keep their own services.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Who may keep a client's services (production variant: client and business
// separation). Making a service asks `record:write` of the business; adding
// or removing one asks it at the client the body names, and the service must
// be a service of this business, else SERVICE_NOT_FOUND before anything runs.
// So a service is never added to a client outside the caller's grants, nor
// from another business, nor to another business's client, nor once the
// client is archived. Each refusal leaves every record, link, type, field and
// client of every business as it was. Every name is made up.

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
import { freshClient, getRecord } from './client-record-world.ts';
import { send } from './client-contacts-commands-world.ts';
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
const NOT_GRANTED = { status: 403, code: 'SCOPE_NOT_GRANTED' };

/** Tia's `record:write` at one client alone. */
async function grantTiaAt(clientId: string): Promise<void> {
  await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
    await grantTo(tx, member(tia), 'write', { kind: 'party', id: clientId }, false, 'record');
  });
}

const unique = (name: string): string => `${name} ${randomUUID().slice(0, 6)}`;

describe.skipIf(serverUrl === undefined)("who may keep a client's services", () => {
  it('a person without record:write is refused every service command and nothing is written', async () => {
    const client = await freshClient('Keyless Services');
    const serviceId = await makeService(unique('Keyless SEO'));
    await linkService(client.id, serviceId);
    const before = await stored();
    for (const [name, command] of [
      ['record.create', SERVICE.make(unique('Never Made'))] as const,
      ...LINK_COMMANDS(client.id, serviceId),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(command, { token: harness.world.mia.token });
      expect(outcome(refused), name).toEqual(NOT_GRANTED);
    }
    expect(await stored()).toEqual(before);
  });

  it("a client outside the caller's grants is refused; the granted one is not; a grant at a client makes no service", async () => {
    const granted = await freshClient('Granted Services');
    const other = await freshClient('Ungranted Services');
    await grantTiaAt(granted.id);
    const serviceId = await makeService(unique('Granted Ads'));
    await linkService(other.id, serviceId);
    const before = await stored();
    for (const [name, command] of [
      ...LINK_COMMANDS(other.id, serviceId),
      // A service is the business's: a grant held at one client makes none.
      ['record.create', SERVICE.make(unique('Never Made'))] as const,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(command, { token: tiaToken });
      expect(outcome(refused), name).toEqual(NOT_GRANTED);
    }
    expect(await stored()).toEqual(before);
    for (const [name, command] of LINK_COMMANDS(granted.id, serviceId)) {
      // oxlint-disable-next-line no-await-in-loop -- in order: add, then remove
      expect(outcome(await send(command, { token: tiaToken })), name).toEqual(OK);
    }
  });

  it("another business's service or client is refused, from either side, and nothing is written", async () => {
    const { world } = harness;
    const bea = { token: world.bea.token, key: 'bravo' };
    const theirs = await freshClient('Bravo Services', world.bea.token, 'bravo');
    const theirService = await makeService(unique('Bravo SEO'), bea);
    await linkService(theirs.id, theirService, bea);
    const ours = await freshClient('Alpha Services');
    const ourService = await makeService(unique('Alpha SEO'));
    const before = await stored();
    // Their service named through our own client: no service of this business.
    for (const [name, command] of LINK_COMMANDS(ours.id, theirService)) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      expect(outcome(await send(command)), name).toEqual(NO_SERVICE);
    }
    // Their client named in alpha, with our service or theirs: no client of this business.
    for (const serviceId of [ourService, theirService]) {
      for (const [name, command] of LINK_COMMANDS(theirs.id, serviceId)) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        const refused = await send(command);
        expect(refused.status, name).toBeGreaterThanOrEqual(403);
        expect(refused.status, name).toBeLessThan(500);
      }
    }
    // Alpha's owner in bravo's path: not a member there.
    const across = await send(SERVICE.link(theirs.id, theirService), { key: 'bravo' });
    expect(across.status).toBeGreaterThanOrEqual(401);
    expect(across.status).toBeLessThan(500);
    expect(await stored()).toEqual(before);
  });

  it('an archived client is refused CLIENT_ARCHIVED for adding and removing a service, and nothing is written', async () => {
    const client = await freshClient('Archived Services');
    const kept = await makeService(unique('Archived Kept'));
    const fresh = await makeService(unique('Archived Fresh'));
    await linkService(client.id, kept);
    const archived = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect(outcome(archived)).toEqual(OK);
    const before = await stored();
    for (const [name, command] of [
      ['record.link', SERVICE.link(client.id, fresh)] as const,
      ['record.unlink', SERVICE.unlink(client.id, kept)] as const,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await send(command);
      expect(outcome(refused), name).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    }
    expect(await stored()).toEqual(before);
    expect((await servicesOf(client.id)).map((row) => row.service)).toEqual([kept]);
  });
});

describe.skipIf(serverUrl === undefined)(
  "isolation: two businesses, two clients, one grant each, each client's services",
  () => {
    it("each person keeps their own client's services and never reaches the other's; a foreign service is SERVICE_NOT_FOUND", async () => {
      const { world } = harness;
      const alphaClient = await freshClient('Isolation Services Alpha');
      const bravoClient = await freshClient('Isolation Services Bravo', world.bea.token, 'bravo');
      await grantTiaAt(alphaClient.id);
      const bea = { token: world.bea.token, key: 'bravo' };
      const alphaService = await makeService(unique('Isolation Alpha Ads'));
      const bravoService = await makeService(unique('Isolation Bravo Ads'), bea);
      await linkService(alphaClient.id, alphaService, { token: tiaToken });
      await linkService(bravoClient.id, bravoService, bea);
      const before = await stored();
      // A foreign service through the caller's own client: SERVICE_NOT_FOUND, before any handler.
      for (const [clientId, serviceId, caller] of [
        [alphaClient.id, bravoService, { token: tiaToken }],
        [bravoClient.id, alphaService, bea],
      ] as const) {
        for (const [name, command] of LINK_COMMANDS(clientId, serviceId)) {
          // oxlint-disable-next-line no-await-in-loop -- each crossing measured alone
          expect(outcome(await send(command, caller)), name).toEqual(NO_SERVICE);
        }
      }
      // The other's client, by its own path or by the caller's.
      for (const [clientId, serviceId, caller] of [
        [bravoClient.id, bravoService, { token: tiaToken }],
        [bravoClient.id, bravoService, { token: tiaToken, key: 'bravo' }],
        [alphaClient.id, alphaService, bea],
        [alphaClient.id, alphaService, { ...bea, key: 'alpha' }],
      ] as const) {
        for (const [name, command] of LINK_COMMANDS(clientId, serviceId)) {
          // oxlint-disable-next-line no-await-in-loop -- each crossing measured alone
          const crossed = await send(command, caller);
          expect(crossed.status, `${name} ${caller.key ?? 'alpha'}`).toBeGreaterThanOrEqual(401);
          expect(crossed.status, name).toBeLessThan(500);
        }
      }
      // Neither reads the other's client, nor so its services.
      const tiaReadsBravo = await getRecord(bravoClient.id, tiaToken);
      expect(tiaReadsBravo.status).toBeGreaterThanOrEqual(401);
      expect(tiaReadsBravo.body['services']).toBeUndefined();
      expect(await stored()).toEqual(before);
      expect((await servicesOf(alphaClient.id)).map((row) => row.service)).toEqual([alphaService]);
      expect((await servicesOf(bravoClient.id)).map((row) => row.service)).toEqual([bravoService]);
      expect((await getRecord(alphaClient.id, tiaToken)).body['services']).toEqual([
        { recordId: alphaService, name: expect.stringContaining('Isolation Alpha Ads') },
      ]);
    });
  },
);
