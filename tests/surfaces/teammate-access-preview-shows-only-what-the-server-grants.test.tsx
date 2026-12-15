// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's preview of a teammate's access (C32, owner check U14):
// "What they may do now" on a person's page draws what that teammate may do
// and which clients it reaches, from `access.read`'s own answer and nothing
// else. It follows each reread, names a client only from the read's client
// records, sends nothing, and goes when the teammate leaves the list or the
// business changes. The world is `access-screen-world.tsx`'s.

import { afterEach, describe, expect, it } from 'vitest';
import { AccessScreen } from '../../apps/web/src/screens/Access.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { mount, settle } from './mount.tsx';
import {
  ACME,
  ADA,
  BOLT,
  MIA,
  MIA_ON_ACME,
  access,
  json,
  live,
  open,
  openPerson,
  pressEnd,
  refusal,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import { openGrant, pickClient, reviewAndGive, tickLevel } from './access-grant-world.tsx';

afterEach(unmountAll);

const HIDDEN = 'c-not-listed-4b7d';
const preview = (view: Awaited<ReturnType<typeof open>>): string =>
  view.find('[data-access="may-do"]')?.textContent ?? '';

async function giveMiaAcme(view: Awaited<ReturnType<typeof open>>): Promise<void> {
  await openGrant(view, MIA.personId);
  await pickClient(view, ACME.clientId);
  await tickLevel(view, 'tasks', 'task:read');
  await reviewAndGive(view);
  await view.click('[data-access="grant"] [data-act="cancel"] button');
}

describe('preview of a teammate on Settings ▸ Access', () => {
  it('after a teammate is given one client, their page names that client only', async () => {
    const api = server([json(access([ADA, MIA])), json(access([ADA, MIA_ON_ACME]))]);
    const view = await open(api.fetch);
    await openPerson(view, MIA.personId);
    expect(preview(view)).toContain('Nothing yet');
    await view.click('[data-act="members"] button');
    await giveMiaAcme(view);
    // The page is the server's reread, not the choice in the form.
    expect(preview(view)).toContain(ACME.name);
    expect(preview(view)).toContain('Tasks: Custom');
    expect(preview(view)).not.toContain(BOLT.name);
    expect(preview(view)).not.toMatch(/whole business/iu);
  });

  it('a refused grant leaves the page as the server last answered', async () => {
    const api = server([json(access([ADA, MIA]))], () => refusal('SCOPE_NOT_GRANTED', 403));
    const view = await open(api.fetch);
    await giveMiaAcme(view);
    expect(preview(view)).toContain('Nothing yet');
    expect(preview(view)).not.toContain(ACME.name);
  });

  it('names a client the read does not list as that, never by its id', async () => {
    const hidden = {
      ...MIA,
      permissions: [{ collection: 'task', action: 'read', scope: { kind: 'party', id: HIDDEN } }],
    };
    const api = server([json(access([ADA, hidden]))]);
    const view = await open(api.fetch);
    await openPerson(view, MIA.personId);
    expect(preview(view)).toMatch(/a client not listed here/iu);
    expect(view.host.innerHTML).not.toContain(HIDDEN);
  });
});

describe('preview of a teammate on Settings ▸ Access: what it sends and when it goes', () => {
  it('sends nothing and asks no other read', async () => {
    const api = server([json(access([ADA, MIA_ON_ACME]))]);
    const view = await open(api.fetch);
    const before = api.calls.length;
    await openPerson(view, MIA.personId);
    await settle();
    expect(api.calls.length).toBe(before);
    expect(preview(view)).toContain(ACME.name);
  });
});

describe('preview of a teammate on Settings ▸ Access: when it goes', () => {
  it('goes when the teammate leaves the list', async () => {
    const api = server([json(access([ADA, MIA_ON_ACME])), json(access([ADA]))]);
    const view = await open(api.fetch);
    await pressEnd(view, MIA.personId);
    await view.click('[data-confirm="end-access"] [data-act="end"] button');
    await settle();
    await settle();
    // Her page goes with her, back to the members list.
    expect(view.find('[data-access="members"]')).not.toBeNull();
    expect(view.find('[data-access="person"]')).toBeNull();
    expect(view.find('[data-access="may-do"]')).toBeNull();
  });

  it('goes when the business changes, even for a person of the same id there', async () => {
    const api = server([json(access([ADA, MIA_ON_ACME]))]);
    const alpha = new OperationsClient({
      origin: '',
      businessKey: 'alpha',
      signedIn: true,
      fetch: api.fetch,
    });
    const beta = new OperationsClient({
      origin: '',
      businessKey: 'beta',
      signedIn: true,
      fetch: api.fetch,
    });
    const view = await mount(<AccessScreen client={alpha} grantKey="alpha:p-ada" />);
    live.push(view);
    await settle();
    await settle();
    await openPerson(view, MIA.personId);
    expect(preview(view)).toContain(ACME.name);
    await view.render(<AccessScreen client={beta} grantKey="beta:p-ada" />);
    await settle();
    await settle();
    // The same answer names a Mia of the same id in beta: her alpha page is not carried over.
    expect(view.find('[data-access="person"]')).toBeNull();
    expect(view.find('[data-access="members"]')).not.toBeNull();
  });
});
