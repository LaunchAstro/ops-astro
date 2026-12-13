// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { afterEach, expect, it } from 'vitest';
import { unmountAll } from '../surfaces/mp-7-11-drawer-fixtures.tsx';
import { bodiesOf, opened, pickedModel, settled, standIn } from './resend-fixture.tsx';

afterEach(unmountAll);

it('a model chosen while a replay rename waits stays selected and is used by later corrections', async () => {
  const api = standIn({ 'conversation.start': ['drop'], 'conversation.rename': ['hold'] });
  const drawer = await opened(api.client);
  await drawer.model('model-a');
  await drawer.ask('Question A');
  await drawer.rename('chat-2', 'Renamed after loss');
  await drawer.model('model-b');
  await drawer.ask('Question A');
  expect(bodiesOf(api.bodies, 'conversation.rename')).toHaveLength(1);
  await drawer.model('model-m3');
  api.release();
  await settled();
  expect(pickedModel()).toBe('model-m3');
  expect([...api.server.values()][0]?.model).toBe('model-m3');
  expect(bodiesOf(api.bodies, 'conversation.set_model').map((body) => body['model'])).toEqual([
    'model-m3',
    'model-m3',
  ]);
});
