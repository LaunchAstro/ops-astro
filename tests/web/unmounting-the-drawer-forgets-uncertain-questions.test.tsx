// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// App removes the drawer when no route matches. Retained tabs persist, but
// uncertain requests currently live only in the mounted drawer. This pins
// that limit without treating the resulting fresh operation as safe replay.

import { afterEach, expect, it } from 'vitest';
import { unmountAll } from '../surfaces/mp-7-11-drawer-fixtures.tsx';
import { identities, opened, settled, standIn, view } from './resend-fixture.tsx';

afterEach(unmountAll);

it('remounting the same owner after a not-found page loses an uncertain first operation', async () => {
  const api = standIn({ 'conversation.start': ['drop'] });
  const drawer = await opened(api.client, { ask: null });
  await drawer.ask('Question A');
  await drawer.page.render(<p>Page not found</p>);
  await settled();
  await drawer.page.render(view(api.client));
  await settled();
  await drawer.ask('Question A');
  const starts = identities(api.sent, 'conversation.start');
  expect(starts).toHaveLength(2);
  expect(starts[1]).not.toBe(starts[0]);
  expect(api.server.size).toBe(2);
});
