// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { afterEach, expect, it } from 'vitest';
import { unmountAll } from '../surfaces/mp-7-11-drawer-fixtures.tsx';
import { identities, opened, settled, standIn } from './resend-fixture.tsx';

afterEach(unmountAll);

it('two identical questions already in flight each keep their identity if both answers are lost', async () => {
  const api = standIn({ 'conversation.message': ['hold-drop', 'hold-drop'] });
  const drawer = await opened(api.client);
  await drawer.ask('Start');
  await drawer.ask('Same question', 'Same question');
  const before = identities(api.sent, 'conversation.message');
  expect(before).toHaveLength(2);
  expect(before[0]).not.toBe(before[1]);
  api.release();
  await settled();
  api.release();
  await settled();
  await drawer.ask('Same question', 'Same question');
  expect(identities(api.sent, 'conversation.message')).toEqual([
    before[0],
    before[1],
    before[0],
    before[1],
  ]);
  expect(api.committed.filter((command) => command === 'conversation.message')).toHaveLength(2);
});
