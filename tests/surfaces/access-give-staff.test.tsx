// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The staff set on Settings ▸ Access, through the real App and client against
// a stand-in API: on a team member's grant screen, Bulk select's staff set
// names every grant it will add before anything is sent, sends one
// `access.grant_preset` for that teammate once confirmed, and the server's
// list is read again after it; a refusal is drawn as one and the list is not
// read again. A client login has no grant screen. What the server gives and
// refuses is `tests/authority/staff-preset.test.ts`'s.

import { afterEach, describe, expect, it } from 'vitest';
import {
  ADA,
  CLEO,
  MIA,
  access,
  json,
  open,
  openPerson,
  refusal,
  rowOf,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import { openGrant, reviewAndGive } from './access-grant-world.tsx';
import type { Mounted } from './mount.tsx';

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

async function pickStaff(view: Mounted): Promise<void> {
  await openGrant(view, MIA.personId);
  await view.click('[data-bulk] .sel > button');
  await view.click('[data-bulk-option="staff"]');
}

describe('the staff set on Settings ▸ Access', () => {
  it('names the six grants before it is sent, sends one preset for the teammate, and shows the reread list', async () => {
    const api = server([json(access([ADA, MIA])), json(access([ADA, MIA_STAFF]))]);
    const view = await open(api.fetch);
    await pickStaff(view);
    const review = view.find('[data-confirm="grant"]')?.textContent ?? '';
    for (const words of ['Tasks: Read, Comment, Edit', 'Time: Edit', 'People: Read', 'Docs: Read'])
      expect(review).toContain(words);
    expect(api.commands()).toEqual([]);
    await reviewAndGive(view);
    expect(api.commands()).toEqual([
      {
        url: '/api/b/alpha/access/grant_preset',
        body: expect.objectContaining({ holderId: MIA.personId, preset: 'staff' }) as unknown,
      },
    ]);
    expect(view.find('[data-access-outcome="done"]')?.textContent).toContain(
      'Gave Mia Alpha the staff set.',
    );
    await view.click('[data-access="grant"] [data-act="cancel"] button');
    const codes = view.all('[data-access="may-do"] [data-code]').map((code) => code.textContent);
    for (const key of STAFF) expect(codes).toContain(key);
  });

  it('is offered to team members only: a client login has no grant screen', async () => {
    const view = await open(server([json(access([ADA, MIA]))]).fetch);
    await openPerson(view, CLEO.personId);
    expect(view.find('[data-access="person"]')).not.toBeNull();
    expect(view.find('[data-access="person"] [data-act="give"]')).toBeNull();
  });

  it('draws a refusal in the server words and does not read the list again', async () => {
    const api = server([json(access([ADA, MIA])), json(access([ADA, MIA_STAFF]))], () =>
      refusal('SCOPE_NOT_GRANTED', 403),
    );
    const view = await open(api.fetch);
    await pickStaff(view);
    await reviewAndGive(view);
    expect(view.find('[data-access-outcome="refused"]')?.textContent).toContain(
      'SCOPE_NOT_GRANTED',
    );
    expect(api.calls.map((call) => call.url)).toEqual([
      '/api/b/alpha/access/read',
      '/api/b/alpha/access/grant_preset',
    ]);
    await view.click('[data-access="grant"] [data-act="cancel"] button');
    await view.click('[data-act="members"] button');
    expect(rowOf(view, MIA.personId)).toContain('No access');
  });
});
