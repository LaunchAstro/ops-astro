// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #2559 on Settings ▸ Access: Give staff access, through the real App and
// client against a stand-in API. The card names every grant it will add
// before it is pressed, sends one `access.grant_preset` for the chosen
// teammate, and draws the server's list again after it; a refusal is drawn as
// one and the list is not read again. What the server gives and refuses is
// `tests/authority/staff-preset.test.ts`'s.

import { afterEach, describe, expect, it } from 'vitest';
import { settle } from './mount.tsx';
import {
  ADA,
  CLEO,
  MIA,
  access,
  choose,
  json,
  open,
  refusal,
  openPerson,
  rowOf,
  server,
  unmountAll,
} from './access-screen-world.tsx';

afterEach(unmountAll);

const whole = { kind: 'business', id: null };
const STAFF = ['task:read', 'task:write', 'time:write', 'task:comment', 'person:read', 'docs:read'];
const MIA_STAFF = {
  ...MIA,
  permissions: STAFF.map((key) => {
    const [collection, action] = key.split(':');
    return { collection, action, scope: whole, stepUp: false };
  }),
};

async function namesSixSendsOne(): Promise<void> {
  const api = server([json(access([ADA, MIA])), json(access([ADA, MIA_STAFF]))]);
  const view = await open(api.fetch);
  const card = view.find('[data-access="give-staff"]');
  expect(card?.textContent).toContain('Give staff access');
  expect(
    view.all('[data-staff-key]').map((each) => (each as HTMLElement).dataset['staffKey']),
  ).toEqual(STAFF);
  expect(card?.textContent).toContain('Post notes and mention people');
  expect(card?.textContent).toContain('Read Docs');
  // Nothing is sent until a teammate is chosen.
  expect(
    view.find('[data-access="give-staff"] button[type="submit"]')?.hasAttribute('disabled'),
  ).toBe(true);
  await choose(view, 'staff-holder', MIA.name);
  await view.click('[data-access="give-staff"] button[type="submit"]');
  await settle();
  await settle();
  expect(api.commands()).toEqual([
    {
      url: '/api/b/alpha/access/grant_preset',
      body: expect.objectContaining({ holderId: MIA.personId, preset: 'staff' }) as unknown,
    },
  ]);
  expect(view.find('[data-access-outcome="done"]')?.textContent).toContain(
    'Gave Mia Alpha staff access.',
  );
  expect(rowOf(view, MIA.personId)).toContain('Tasks: Edit');
  await openPerson(view, MIA.personId);
  const codes = view.all('[data-access="may-do"] [data-code]').map((code) => code.textContent);
  for (const key of STAFF) expect(codes).toContain(key);
}

async function teamOnly(): Promise<void> {
  const view = await open(server([json(access([ADA, MIA]))]).fetch);
  await view.click('[data-field="staff-holder"] button.sel__btn');
  const holders = view
    .all('[data-field="staff-holder"] [role="option"]')
    .map((each) => each.textContent);
  expect(holders).toContain(MIA.name);
  expect(holders).not.toContain(CLEO.name);
}

async function refusalDrawn(): Promise<void> {
  const api = server([json(access([ADA, MIA])), json(access([ADA, MIA_STAFF]))], () =>
    refusal('SCOPE_NOT_GRANTED', 403),
  );
  const view = await open(api.fetch);
  await choose(view, 'staff-holder', MIA.name);
  await view.click('[data-access="give-staff"] button[type="submit"]');
  await settle();
  await settle();
  expect(view.find('[data-access-outcome="refused"]')?.textContent).toContain('SCOPE_NOT_GRANTED');
  expect(api.calls.map((call) => call.url)).toEqual([
    '/api/b/alpha/access/read',
    '/api/b/alpha/access/grant_preset',
  ]);
  expect(rowOf(view, MIA.personId)).toContain('No access');
}

describe('Give staff access on Settings ▸ Access', () => {
  it(
    'names the six grants before it is pressed, sends one preset for the teammate, and shows the reread list',
    namesSixSendsOne,
  );
  it('offers team members only: a client is never a choice', teamOnly);
  it('draws a refusal in the server words and does not read the list again', refusalDrawn);
});
