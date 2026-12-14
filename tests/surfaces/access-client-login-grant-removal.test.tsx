// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A client login is listed in Settings ▸ Access because they hold grants in
// this business, so their page offers each grant's Remove, sent as
// `access.revoke` by grant id once confirmed, as a team member's does. Through
// the real App and client against the stand-in API of `access-screen-world.tsx`.

import { afterEach, describe, expect, it } from 'vitest';
import { settle } from './mount.tsx';
import {
  ACME,
  ADA,
  CLEO,
  MIA,
  access,
  json,
  open,
  openPerson,
  server,
  unmountAll,
} from './access-screen-world.tsx';

afterEach(unmountAll);

describe("Settings ▸ Access a client login's page", () => {
  it('removes their grant by its id once confirmed, then reads the list again', async () => {
    const gone = { ...CLEO, permissions: [], grants: [] };
    const api = server([
      json(access([ADA, MIA])),
      json({ ...access([ADA, MIA]), clients: [gone] }),
    ]);
    const view = await open(api.fetch);
    await openPerson(view, CLEO.personId);
    await view.click('[data-access="person"] [data-policy-remove] button');
    await view.click('[data-revoke-grant="g-cleo-acme"] button');
    expect(api.commands()).toEqual([]);
    expect(view.find('[data-confirm="revoke-grant"]')?.textContent).toContain(ACME.name);
    await view.click('[data-confirm="revoke-grant"] [data-act="revoke"] button');
    await settle();
    await settle();
    expect(api.commands()).toEqual([
      {
        url: '/api/b/alpha/access/revoke',
        body: expect.objectContaining({ grantId: 'g-cleo-acme' }),
      },
    ]);
    expect(api.calls.filter((call) => call.url.endsWith('/access/read'))).toHaveLength(2);
    expect(view.find('[data-revoke-grant="g-cleo-acme"]')).toBeNull();
  });
});
