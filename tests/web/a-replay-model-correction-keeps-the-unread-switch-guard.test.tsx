// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import { unmountAll } from '../surfaces/mp-7-11-drawer-fixtures.tsx';
import { identities, lines, opened, pickedModel, standIn } from './resend-fixture.tsx';

afterEach(unmountAll);

it('a refused replay model correction shows the model kept by the original start', async () => {
  const api = standIn({ 'conversation.start': ['drop'], 'conversation.set_model': ['refuse'] });
  const drawer = await opened(api.client);
  await drawer.model('model-a');
  await drawer.ask('Question A');
  await drawer.model('model-b');
  await drawer.ask('Question A');
  expect([...api.server.values()][0]?.model).toBe('model-a');
  expect(pickedModel()).toBe('model-a');
  await drawer.ask('A fresh question');
  expect(identities(api.sent, 'conversation.message')).toHaveLength(1);
});

it('a lost replay model correction holds fresh questions until its model can be read', async () => {
  const api = standIn({ 'conversation.start': ['drop'] });
  const mutate = api.client.mutate.bind(api.client);
  const read = api.client.read.bind(api.client);
  let switching = false;
  let readable = false;
  vi.spyOn(api.client, 'mutate').mockImplementation(async (name, body, options) => {
    if (name === 'conversation.set_model') {
      switching = true;
      return { unavailable: true, because: 'The model change response was lost.' };
    }
    return await mutate(name, body, options);
  });
  vi.spyOn(api.client, 'read').mockImplementation(async (name, body) => {
    if (name === 'conversation.models' && switching && !readable) {
      return { unavailable: true, because: 'The model cannot be read yet.' };
    }
    return await read(name, body);
  });
  const drawer = await opened(api.client);
  await drawer.model('model-a');
  await drawer.ask('Question A');
  await drawer.model('model-b');
  await drawer.ask('Question A');
  const starts = identities(api.sent, 'conversation.start');
  expect(starts).toEqual([starts[0], starts[0]]);
  await drawer.ask('A fresh question');
  expect(identities(api.sent, 'conversation.message')).toEqual([]);
  expect(lines().join('\n')).toContain('Not sent:');
  readable = true;
  await drawer.ask('A fresh question');
  expect(identities(api.sent, 'conversation.message')).toHaveLength(1);
});
