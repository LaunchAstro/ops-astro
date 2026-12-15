// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// An archived client on Settings ▸ Access (#2209). `access.read` keeps every
// client of the business in `clientRecords`, an archived one marked
// `archived: true`, so a grant or privacy row over it still names it. The
// screen offers it in neither picker: not among the clients a grant may be
// over, and not in the client privacy form, since nothing new is meant for it.

import { afterEach, describe, expect, it } from 'vitest';
import {
  ACME,
  ADA,
  BOLT,
  MIA,
  access,
  json,
  open,
  rowOf,
  server,
  unmountAll,
} from './access-screen-world.tsx';
import { openGrant, pickClient } from './access-grant-world.tsx';
import type { Mounted } from './mount.tsx';

afterEach(unmountAll);

const MIA_ON_BOLT = {
  ...MIA,
  permissions: [
    { collection: 'task', action: 'read', scope: { kind: 'party', id: BOLT.clientId } },
  ],
};

const withBoltArchived = () => ({
  ...access([ADA, MIA_ON_BOLT]),
  clientRecords: [ACME, { ...BOLT, archived: true }],
});

/** The labels a kit select offers, read after opening it as a person does. */
async function offered(view: Mounted, field: string): Promise<readonly string[]> {
  await view.click(`[data-field="${field}"] button.sel__btn`);
  return view.all(`[data-field="${field}"] [role="option"]`).map((each) => each.textContent ?? '');
}

describe('an archived client on Settings ▸ Access', () => {
  it('is not offered among the clients when giving access, while a live client is', async () => {
    const view = await open(server([json(withBoltArchived())]).fetch);
    await openGrant(view, MIA.personId);
    await pickClient(view, ACME.clientId);
    expect(view.find(`[data-client-pick="${ACME.clientId}"]`)).not.toBeNull();
    expect(view.find(`[data-client-pick="${BOLT.clientId}"]`)).toBeNull();
  });

  it('is not offered in the client privacy form', async () => {
    const view = await open(server([json(withBoltArchived())]).fetch);
    const clients = await offered(view, 'privacy-client');
    expect(clients).toContain(ACME.name);
    expect(clients).not.toContain(BOLT.name);
  });

  it('is still named on a permission held over it', async () => {
    const view = await open(server([json(withBoltArchived())]).fetch);
    expect(rowOf(view, MIA.personId)).toContain(BOLT.name);
  });
});
