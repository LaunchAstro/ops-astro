// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The grant screen's sends when an answer is lost: the list is read again, so
// a grant the server stored is shown held and never sent again, and one it
// never stored is offered again and sent once more, with the same body (under
// its own operation id, as the held sender keeps it), so the server never
// makes a second grant.

import { afterEach, expect, it } from 'vitest';
import { AccessScreen } from '../../apps/web/src/screens/Access.tsx';
import { raceServer, stored } from '../web/write-race-support.tsx';
import { mount, settle, type Mounted } from './mount.tsx';
import { ADA, MIA, access, openPerson } from './access-screen-world.tsx';

const live: Mounted[] = [];
afterEach(async () => {
  for (const view of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one screen at a time, as React's act needs
    await view.unmount();
  }
});

const WHOLE = { kind: 'business', id: null };

function world() {
  const given: { collection: string; action: string }[] = [];
  const api = raceServer((path, body) => {
    if (path === '/access/read') {
      const grants = given.map((each, at) => ({
        grantId: `g-${String(at)}`,
        ...each,
        scope: WHOLE,
      }));
      const permissions = given.map((each) => ({ ...each, scope: WHOLE, stepUp: false }));
      return { status: 200, body: access([ADA, { ...MIA, grants, permissions }]) };
    }
    given.push({ collection: String(body['collection']), action: String(body['action']) });
    return stored(1);
  });
  return { given, ...api };
}

async function pressGive(view: Mounted): Promise<void> {
  if (view.find('[data-confirm="grant"]') === null)
    await view.click('[data-access="grant"] [data-act="review"] button');
  await view.click('[data-confirm="grant"] [data-act="send"] button');
  for (let turn = 0; turn < 6; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each grant is answered before the next is sent
    await settle();
  }
}

async function openGrant(api: ReturnType<typeof world>): Promise<Mounted> {
  const view = await mount(<AccessScreen client={api.client} grantKey="alpha:ada:0" />);
  live.push(view);
  await settle();
  await settle();
  await openPerson(view, MIA.personId);
  await view.click('[data-access="person"] [data-act="give"] button');
  await view.click('[data-area="tasks"] [data-area-toggle] button');
  return view;
}

const tick = async (view: Mounted, key: string): Promise<void> => {
  if (view.find(`[data-level="${key}"]`) === null)
    await view.click('[data-permission="task"] [data-act="details"] button');
  await view.click(`[data-level="${key}"] button[role="checkbox"]`);
};
const grantsSent = (api: ReturnType<typeof world>) =>
  api.sent.filter((each) => each.path === '/access/grant');

it('a grant whose answer is lost before the server stores it is offered again and sent once more', async () => {
  const api = world();
  const view = await openGrant(api);
  await tick(view, 'task:write');
  api.fates.push('unreachable');
  await pressGive(view);
  expect(view.find('[data-access-outcome="refused"]')).not.toBeNull();
  // The reread does not hold it, so the review still names it.
  expect(view.find('[data-confirm="grant"]')?.textContent).toContain('Tasks: Edit');
  await pressGive(view);
  expect(grantsSent(api).map((each) => each.body['action'])).toEqual(['write']);
  expect(api.given, 'the server stored it once').toHaveLength(1);
});

it('a grant whose answer is lost after the server stored it is read as held and never sent again', async () => {
  const api = world();
  const view = await openGrant(api);
  await tick(view, 'task:write');
  api.fates.push('lose');
  await pressGive(view);
  expect(view.find('[data-access-outcome="refused"]')).not.toBeNull();
  expect(view.find('[data-confirm="grant"]'), 'nothing is left to give').toBeNull();
  expect(
    view.find('[data-access="grant"] [data-act="review"] button')?.hasAttribute('disabled'),
  ).toBe(true);
  expect(grantsSent(api)).toHaveLength(1);
  expect(api.given, 'the server stored it once').toHaveLength(1);
});

it('after a lost answer behind a stored grant, the reread shows both held and nothing is sent again', async () => {
  const api = world();
  const view = await openGrant(api);
  await tick(view, 'task:read');
  await tick(view, 'task:write');
  api.fates.push('answer', 'lose');
  await pressGive(view);
  expect(api.given).toHaveLength(2);
  const write = view.find('[data-level="task:write"] button[role="checkbox"]');
  expect(write?.getAttribute('aria-checked')).toBe('true');
  expect(write?.hasAttribute('disabled'), 'held now, as the reread says').toBe(true);
  expect(
    view.find('[data-access="grant"] [data-act="review"] button')?.hasAttribute('disabled'),
    'nothing left to give',
  ).toBe(true);
  expect(grantsSent(api)).toHaveLength(2);
});
