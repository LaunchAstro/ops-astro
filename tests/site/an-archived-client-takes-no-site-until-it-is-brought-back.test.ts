// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #3822: client.bind_site on an archived client answers as on a made-up one and writes no site or page, an archive under way included; once the client is brought back it binds as before.
//
// #3822: `client.bind_site` on an archived client answers as on a made-up one
// and writes nothing, as `onboarding.start` does. An archive under way is
// waited for and then seen. Brought back, the client takes its site as before.
// The world is C60's (`c60-client-privacy-world.ts`); every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { archiveClient } from '../../packages/core-records/src/clients/clients.ts';
import { serverUrl, type Answer } from '../acceptance/world.ts';
import { blockedIn, holdApp } from '../api/carried-exchange-fixture.ts';
import {
  appliedDetail,
  as,
  harness,
  newClient,
  outcome,
  useClientsWorld,
} from '../authority/c60-client-privacy-world.ts';

useClientsWorld();

const MADE_UP = '00000000-0000-4000-8000-000000003822';

/** Ada, who holds every key, binds `clientId` to a site of its own. */
const bindSite = async (clientId: string): Promise<Answer> => {
  const tag = randomUUID().slice(0, 8);
  return await as('/client/bind_site', {
    operationId: randomUUID(),
    clientId,
    repository: `client-sites/site-${tag}`,
    defaultBranch: 'main',
    project: `prj_${tag}`,
    pages: [{ pageUrl: `https://site-${tag}.example/about`, path: 'src/pages/about.astro' }],
  });
};

/** The client's site and page rows, counted as the administrator. */
const boundTo = async (clientId: string): Promise<number | undefined> =>
  (
    await harness.world.db.admin.execute<{ readonly n: number }>(
      `select ((select count(*) from public.party_sites where party_id = $1)
             + (select count(*) from public.party_site_pages where party_id = $1))::int as n`,
      [clientId],
    )
  )[0]?.n;

async function anArchivedClientIsRefused(): Promise<void> {
  const clientId = await newClient('Archived Clinic');
  const held = await holdApp(harness.world.db.appUrl, harness.world.alpha, async (tx) => {
    const done = await archiveClient(tx, clientId, String(harness.world.ada.actorId));
    expect(done.ok, 'the held archive').toBe(true);
  });
  const racing = bindSite(clientId);
  // Parked behind the archive, or already answered, which the assertion below then refuses.
  await Promise.race([racing, blockedIn(harness.world.db.admin, '')]);
  await held.letGo();
  expect(outcome(await racing)).toEqual({ status: 404, code: 'NOT_FOUND' });
  const archived = await bindSite(clientId);
  expect(archived.text).toBe((await bindSite(MADE_UP)).text);
  expect(outcome(archived)).toEqual({ status: 404, code: 'NOT_FOUND' });
  expect(await boundTo(clientId)).toBe(0);
  // Brought back, it binds as before.
  appliedDetail(
    await as('/client/unarchive', { operationId: randomUUID(), clientId }),
    'the unarchive',
  );
  expect(appliedDetail(await bindSite(clientId), 'the bind')).toEqual({ clientId });
  expect(await boundTo(clientId)).toBe(2);
}

describe.skipIf(serverUrl === undefined)('client.bind_site on an archived client', () => {
  it(
    'answers as on a made-up client and writes nothing, an archive under way included; brought back, it binds',
    anArchivedClientIsRefused,
  );
});
