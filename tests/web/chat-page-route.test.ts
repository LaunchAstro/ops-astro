// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { matchRoute } from '../../apps/web/src/routes.ts';

it('the chat page resolves as an authenticated agency route', () => {
  const route = matchRoute('/chat');
  expect(route?.id).toBe('agency:chat');
  expect(route?.route.authenticated).toBe(true);
});
