// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access's grant grid where places differ, through the real App
// and client against the stand-in API of `access-screen-world.tsx`.
//
// What these prove: clients holding different things are never folded into
// one: the row reads Custom, Details says which client holds what, and each
// grant goes only to a client lacking it; a level may be chosen only where it
// takes nothing held away, and View everywhere and Clear choices never take
// anything away; and a client row says when business-wide access also applies
// to it. The giving screen never sends `access.revoke`.

import { afterEach, describe, expect, it } from 'vitest';
import {
  ACME,
  ADA,
  BOLT,
  MIA,
  access,
  json,
  open,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import {
  chooseLevel,
  openGrant,
  pickClient,
  reviewAndGive,
  tickLevel,
} from './access-grant-world.tsx';
import type { Mounted } from './mount.tsx';

afterEach(unmountAll);

const WHOLE = { kind: 'business', id: null };
const ON = (client: { clientId: string }) => ({ kind: 'party', id: client.clientId });
const grant = (grantId: string, key: string, scope: unknown) => {
  const [collection, action] = key.split(':');
  return { grantId, collection, action, scope };
};
const holding = (grants: readonly ReturnType<typeof grant>[]) => ({
  ...MIA,
  grants,
  permissions: [],
});

/** Tasks Read and Edit on Acme; Tasks Read alone on Bolt. */
const UNEQUAL = holding([
  grant('g-acme-read', 'task:read', ON(ACME)),
  grant('g-acme-write', 'task:write', ON(ACME)),
  grant('g-bolt-read', 'task:read', ON(BOLT)),
]);

const grants = (api: ReturnType<typeof server>) =>
  api
    .commands()
    .map((call) => [call.url.split('/').pop(), call.body['action'], call.body['clientId']]);

async function bothClients(view: Mounted): Promise<void> {
  await openGrant(view, MIA.personId);
  await pickClient(view, ACME.clientId);
  await view.click(`[data-client-pick="${BOLT.clientId}"] button[role="checkbox"]`);
}

describe('Settings ▸ Access grant grid, clients holding different things', () => {
  it('reads Custom, and Details says which client holds each action', async () => {
    const api = server([json(access([ADA, UNEQUAL]))]);
    const view = await open(api.fetch);
    await bothClients(view);
    await tickLevel(view, 'tasks', 'task:comment');
    expect(view.find('[data-permission="task"] [data-row-custom]')).not.toBeNull();
    const write = view.find('[data-level="task:write"]');
    expect(write?.textContent).toContain(`held on ${ACME.name}`);
    expect(write?.querySelector('button')?.getAttribute('aria-checked')).toBe('false');
    expect(view.find('[data-level="task:read"] button')?.getAttribute('aria-checked')).toBe('true');
    expect(api.commands()).toEqual([]);
  });

  it('gives an action ticked in Details only to the clients lacking it', async () => {
    const api = server([json(access([ADA, UNEQUAL]))]);
    const view = await open(api.fetch);
    await bothClients(view);
    await tickLevel(view, 'tasks', 'task:write');
    await reviewAndGive(view);
    expect(grants(api)).toEqual([['grant', 'write', BOLT.clientId]]);
  });

  it('gives a level each client lacks part of, client by client', async () => {
    const api = server([json(access([ADA, UNEQUAL]))]);
    const view = await open(api.fetch);
    await bothClients(view);
    await chooseLevel(view, 'tasks', 'task', 'edit');
    await reviewAndGive(view);
    expect(grants(api)).toEqual([
      ['grant', 'comment', ACME.clientId],
      ['grant', 'comment', BOLT.clientId],
      ['grant', 'write', BOLT.clientId],
    ]);
  });
});

describe('Settings ▸ Access grant grid never takes away while giving', () => {
  it('offers no level that would take a held action away', async () => {
    const view = await open(
      server([json(access([ADA, holding([grant('g-w', 'task:write', WHOLE)])]))]).fetch,
    );
    await openGrant(view, MIA.personId);
    await chooseLevel(view, 'tasks', 'task', 'view');
    const viewTick = view.find('[data-level-pick="task view"] button');
    expect(viewTick?.hasAttribute('disabled')).toBe(true);
    expect(viewTick?.getAttribute('aria-checked')).toBe('false');
  });

  it("adds View everywhere without taking away a Custom row's extras", async () => {
    const api = server([json(access([ADA, holding([grant('g-w', 'task:write', WHOLE)])]))]);
    const view = await open(api.fetch);
    await openGrant(view, MIA.personId);
    await view.click('[data-bulk] .sel > button');
    await view.click('[data-bulk-option="read"]');
    await reviewAndGive(view);
    const sent = grants(api);
    expect(sent.every(([command]) => command === 'grant')).toBe(true);
    expect(sent).toContainEqual(['grant', 'read', null]);
    expect(sent).toContainEqual(['grant', 'comment', null]);
    expect(sent).not.toContainEqual(['grant', 'write', null]);
  });

  it('leaves nothing to confirm after Clear choices', async () => {
    const api = server([json(access([ADA, MIA]))]);
    const view = await open(api.fetch);
    await openGrant(view, MIA.personId);
    await chooseLevel(view, 'tasks', 'task', 'edit');
    await view.click('[data-bulk] .sel > button');
    await view.click('[data-bulk-option="clear"]');
    expect(
      view.find('[data-access="grant"] [data-act="review"] button')?.hasAttribute('disabled'),
    ).toBe(true);
    expect(api.commands()).toEqual([]);
  });
});

describe('Settings ▸ Access grant grid, broader access', () => {
  it('says on a client row that business-wide access also applies', async () => {
    const full = ['read', 'comment', 'write', 'assign', 'share', 'decide', 'manage'].map((action) =>
      grant(`g-${action}`, `task:${action}`, WHOLE),
    );
    const view = await open(server([json(access([ADA, holding(full)]))]).fetch);
    await openGrant(view, MIA.personId);
    await pickClient(view, ACME.clientId);
    await chooseLevel(view, 'tasks', 'task', 'view');
    expect(view.find('[data-permission="task"] [data-broader]')?.textContent).toBe(
      'Whole business: Full access also applies',
    );
  });
});
