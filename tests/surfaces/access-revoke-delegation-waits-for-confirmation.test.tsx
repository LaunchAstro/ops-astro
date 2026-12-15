// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Revoke delegation is confirmed before anything is sent, as ending access
// and revoking a grant already are.

import { expect, it } from 'vitest';
import { AccessScreen } from '../../apps/web/src/screens/Access.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { access, ADA, MIA, json, pressRevokeDelegation } from './access-screen-world.tsx';
import { mount, settle } from './mount.tsx';

it('Revoke delegation waits for confirmation before sending', async () => {
  const sent: string[] = [];
  const live: string[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: (input) => {
      const path = String(input);
      if (path === '/api/b/alpha/live?topic=access&topic=account') {
        live.push(path);
        return Promise.resolve(
          new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } }),
        );
      }
      if (path.endsWith('/access/read')) return Promise.resolve(json(access([ADA, MIA])));
      if (path.endsWith('/session/capabilities')) return Promise.resolve(json({ grants: [] }));
      sent.push(path);
      return Promise.resolve(json({ recordId: 'r', revision: 1 }));
    },
  });
  const view = await mount(<AccessScreen client={client} grantKey="alpha:ada:0" />);
  await settle();
  await settle();
  await pressRevokeDelegation(view, 'd-1');
  await settle();
  expect(live).toEqual(['/api/b/alpha/live?topic=access&topic=account']);
  expect(sent, 'the first press must ask for confirmation without revoking').toEqual([]);
});
