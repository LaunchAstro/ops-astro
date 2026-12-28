// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Business separation for the services list: service.list answers this business's live services by name and never a second business's; a person holding nothing is refused SCOPE_NOT_GRANTED, a client login NOT_FOUND, and an agent never reads it.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The business's services, the list a client's services card picks from
// (production variant: business separation). `service.list` answers this
// business's live services by name, names only, and never another
// business's. A team member whose grants reach any client of the business
// reads it; a person holding nothing, or whose grants reach no client (a task
// alone), is refused SCOPE_NOT_GRANTED, a client login is refused NOT_FOUND, and an
// agent never reads it, by delegation or standing credential. Every name is
// made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { enrol, grantTo } from '../commands/fixture.ts';
import { tokenFor } from '../acceptance/cast.ts';
import { agentPath, bearer, call, serverUrl, type Answer } from '../acceptance/world.ts';
import {
  as,
  clientToken,
  harness,
  member,
  outcome,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import {
  credentialUpdate,
  delegationFor,
  freshClient,
  standingCredential,
} from './client-record-world.ts';
import { makeService } from './client-services-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

interface Listed {
  readonly recordId: string;
  readonly name: string;
}

const listServices = async (token: string, key = 'alpha'): Promise<Answer> =>
  await as('/service/list', {}, token, key);

/** The services a caller reads; the read must answer. */
async function servicesFor(token: string, key = 'alpha'): Promise<readonly Listed[]> {
  const answer = await listServices(token, key);
  expect(outcome(answer), `service.list ${key}`).toEqual(OK);
  return answer.body['services'] as readonly Listed[];
}

const unique = (name: string): string => `${name} ${randomUUID().slice(0, 6)}`;

describe.skipIf(serverUrl === undefined)("the business's services", () => {
  it("service.list answers this business's live services by name, and a second business's never appear", async () => {
    const { world } = harness;
    const zeta = await makeService(unique('zeta Hosting'));
    const alpha = await makeService(unique('Alpha Ads'));
    const gone = await makeService(unique('Gone Socials'));
    // Trashed whole, as the trash writes it: when, by whom, in which batch.
    await world.db.admin.execute(
      `update public.records
          set deleted_at = now(), deleted_by_actor_id = $2, trash_batch_id = gen_random_uuid()
        where id = $1`,
      [gone, world.ada.actorId],
    );
    const bravoName = unique('Bravo Only Websites');
    const bravo = await makeService(bravoName, { token: world.bea.token, key: 'bravo' });

    const listed = await servicesFor(world.ada.token);
    const ids = listed.map((row) => row.recordId);
    expect(ids).toContain(alpha);
    expect(ids).toContain(zeta);
    expect(ids).not.toContain(gone);
    expect(ids.indexOf(alpha)).toBeLessThan(ids.indexOf(zeta));
    expect(Object.keys(listed[0] ?? {}).toSorted()).toEqual(['name', 'recordId']);
    const names = listed.map((row) => row.name.toLowerCase());
    expect(names).toEqual(names.toSorted());
    const raw = JSON.stringify(listed);
    expect(raw).not.toContain(bravo);
    expect(raw).not.toContain(bravoName);

    const theirs = await servicesFor(world.bea.token, 'bravo');
    expect(theirs.map((row) => row.recordId)).toContain(bravo);
    expect(JSON.stringify(theirs)).not.toContain(alpha);
  });

  it('a person whose grants reach one client reads it; a person holding nothing, or a grant reaching no client, is refused SCOPE_NOT_GRANTED', async () => {
    const { world } = harness;
    const service = await makeService(unique('Reach Ads'));
    const refused = await listServices(tiaToken);
    expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(refused.body['services']).toBeUndefined();

    // A grant at one task reaches no client: the book is empty to it, and the
    // business's services are refused, not listed.
    const tom = await enrol(world.db.app, world.alpha, `tom-${randomUUID().slice(0, 8)}`);
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(
        tx,
        member(tom),
        'read',
        { kind: 'record', id: harness.alphaTask.id },
        false,
        'task',
      );
    });
    const tomToken = await tokenFor(tom.presented.subject);
    const book = await as('/client/list', {}, tomToken, 'alpha');
    expect(outcome(book)).toEqual(OK);
    expect(book.body['clients']).toEqual([]);
    const taskOnly = await listServices(tomToken);
    expect(outcome(taskOnly)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(JSON.stringify(taskOnly.body)).not.toContain(service);

    const client = await freshClient('Reached Services Client');
    const ola = await enrol(world.db.app, world.alpha, `ola-${randomUUID().slice(0, 8)}`);
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, member(ola), 'write', { kind: 'party', id: client.id }, false, 'record');
    });
    const olaToken = await tokenFor(ola.presented.subject);
    expect((await servicesFor(olaToken)).map((row) => row.recordId)).toContain(service);
  });

  it('a client login is refused NOT_FOUND, and an agent never reads it, by delegation or standing credential', async () => {
    const hidden = unique('Hidden From Outsiders');
    const service = await makeService(hidden);
    const outsider = await listServices(clientToken);
    expect(outcome(outsider)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(outsider.body['services']).toBeUndefined();
    const client = await freshClient('Services Agent Client');
    const live = await delegationFor(client.id, 'services_read');
    const { api, agent: login } = harness.world;
    const read = agentPath('alpha', '/service/list');
    const delegated = await call(
      api,
      read,
      {},
      {
        ...bearer(login.token),
        [DELEGATION_HEADER]: live,
      },
    );
    expect(outcome(delegated)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    // A successful client write proves the standing credential signs in.
    const secret = await standingCredential();
    const wrote = await credentialUpdate(secret, client.id, client.revision, {
      lifecycle: 'Active',
    });
    expect(outcome(wrote)).toEqual(OK);
    const standing = await call(api, read, {}, bearer(secret));
    expect(outcome(standing)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
    for (const answer of [outsider, delegated, standing]) {
      expect(answer.body['services']).toBeUndefined();
      expect(JSON.stringify(answer.body)).not.toContain(service);
      expect(JSON.stringify(answer.body)).not.toContain(hidden);
    }
  });
});
