// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access keeps each client, each record and each business apart.
//
// What these prove: two clients with the same name keep a chip each on a
// policy and a place each under what the person may do; two record grants
// keep a policy row each; a removal confirmed after a reread no longer lists
// its grant sends nothing; and a person's page never comes back after the
// screen switches business and back before the read answers.

import { afterEach, describe, expect, it } from 'vitest';
import { AccessScreen } from '../../apps/web/src/screens/Access.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from './mount.tsx';
import {
  ACME,
  ADA,
  BOLT,
  MIA,
  access,
  choose,
  heldAnswer,
  json,
  open,
  openPerson,
  server,
  showGrant,
  unmountAll,
} from './access-screen-world.tsx';

afterEach(unmountAll);

const grant = (grantId: string, action: string, kind: string, id: string | null) => ({
  grantId,
  collection: 'task',
  action,
  scope: { kind, id },
});

/** Mia holding these grants, and the permissions they give her now. */
const mia = (grants: readonly ReturnType<typeof grant>[]) => ({
  ...MIA,
  grants,
  permissions: grants.map(({ collection, action, scope }) => ({
    collection,
    action,
    scope,
    stepUp: false,
  })),
});

const SAME_NAMES = [
  { ...ACME, name: 'Same client' },
  { ...BOLT, name: 'Same client' },
];

describe('Settings ▸ Access keeps same-named clients and records apart', () => {
  it('keeps a chip for each of two clients with the same name on one policy', async () => {
    const both = mia([
      grant('g-a', 'read', 'party', ACME.clientId),
      grant('g-b', 'read', 'party', BOLT.clientId),
    ]);
    const view = await open(
      server([json({ ...access([ADA, both]), clientRecords: SAME_NAMES })]).fetch,
    );
    await openPerson(view, MIA.personId);
    expect(view.all('[data-policy]')).toHaveLength(1);
    expect(view.all('[data-policy] [data-applies-to]')).toHaveLength(2);
  });

  it('keeps a place for each of two clients with the same name under what they may do', async () => {
    const apart = mia([
      grant('g-a', 'read', 'party', ACME.clientId),
      grant('g-b', 'write', 'party', BOLT.clientId),
    ]);
    const view = await open(
      server([json({ ...access([ADA, apart]), clientRecords: SAME_NAMES })]).fetch,
    );
    await openPerson(view, MIA.personId);
    const places = view.all('[data-access="may-do"] > li').map((each) => each.textContent ?? '');
    expect(places).toHaveLength(2);
    expect(places[0]).toContain('Tasks: Custom');
    expect(places[0]).toContain('Read');
    expect(places[0]).not.toContain('Edit');
    expect(places[1]).toContain('Edit');
  });

  it('keeps a policy row for each record', async () => {
    const records = mia([
      grant('g-a', 'read', 'record', 'r-a'),
      grant('g-b', 'write', 'record', 'r-b'),
    ]);
    const view = await open(server([json(access([ADA, records]))]).fetch);
    await openPerson(view, MIA.personId);
    expect(view.all('[data-policy]')).toHaveLength(2);
  });
});

describe('Settings ▸ Access sends nothing for a grant the read no longer lists', () => {
  it('closes a removal confirmation once a reread no longer lists its grant', async () => {
    const before = mia([grant('g-old', 'read', 'party', ACME.clientId)]);
    const after = mia([grant('g-new', 'read', 'party', ACME.clientId)]);
    const api = server([json(access([ADA, before])), json(access([ADA, after]))]);
    const view = await open(api.fetch);
    await showGrant(view, MIA.personId, 'g-old');
    await view.click('[data-revoke-grant="g-old"] button');
    expect(view.find('[data-confirm="revoke-grant"]')).not.toBeNull();
    // Another act on the members list reads the list again: g-old has gone.
    await view.click('[data-act="members"] button');
    await choose(view, 'privacy-client', ACME.name);
    await view.click('[data-privacy-setting="health"] button[role="switch"]');
    await view.click('[data-access="client-privacy"] button[type="submit"]');
    await settle();
    await settle();
    expect(api.calls.filter((call) => call.url.endsWith('/access/read'))).toHaveLength(2);
    expect(view.find('[data-confirm="revoke-grant"]')).toBeNull();
    expect(api.commands().filter((call) => call.url.endsWith('/access/revoke'))).toEqual([]);
  });
});

/** A client for one business whose access read answers `body`, or waits on `held`. */
function clientOf(businessKey: string, body: unknown, held?: Promise<Response>): OperationsClient {
  return new OperationsClient({
    origin: '',
    businessKey,
    signedIn: true,
    fetch: ((url: string | URL) => {
      if (String(url).endsWith('/session/capabilities'))
        return Promise.resolve(json({ ok: true, grants: [] }));
      if (String(url).endsWith('/access/read')) return held ?? Promise.resolve(json(body));
      return Promise.resolve(json({ recordId: 'r', revision: 1 }));
    }) as typeof fetch,
  });
}

describe('Settings ▸ Access after a business switch', () => {
  it('shows the members list, not the old page, after switching away and back before the read answers', async () => {
    const alpha = clientOf('alpha', access([ADA, MIA]));
    const waiting = heldAnswer();
    const beta = clientOf('beta', {}, waiting.promise);
    const view = await mount(<AccessScreen client={alpha} grantKey="alpha:ada:0" />);
    await settle();
    await settle();
    await openPerson(view, MIA.personId);
    await view.render(<AccessScreen client={beta} grantKey="beta:ada:0" />);
    await view.render(<AccessScreen client={alpha} grantKey="alpha:ada:0" />);
    await settle();
    await settle();
    waiting.resolve(json(access([])));
    await settle();
    expect(view.find('[data-access="person"]')).toBeNull();
    expect(view.find('[data-access="members"]')).not.toBeNull();
  });
});
