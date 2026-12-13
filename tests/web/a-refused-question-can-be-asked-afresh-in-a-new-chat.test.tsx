// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { afterEach, expect, it } from 'vitest';
import { unmountAll } from '../surfaces/mp-7-11-drawer-fixtures.tsx';
import { bodiesOf, identities, lines, opened, settled, standIn } from './resend-fixture.tsx';

afterEach(unmountAll);

it('a definite first refusal lets the same words use a newly chosen model', async () => {
  const api = standIn({ 'conversation.start': ['refuse'] });
  const drawer = await opened(api.client);
  await drawer.model('model-a');
  await drawer.ask('Question A');
  await drawer.model('model-b');
  await drawer.ask('Question A');
  const ids = identities(api.sent, 'conversation.start');
  expect(ids).toHaveLength(2);
  expect(ids[1]).not.toBe(ids[0]);
  expect(bodiesOf(api.bodies, 'conversation.start')[1]?.['model']).toBe('model-b');
  expect(api.server.size).toBe(1);
});

it('an uncertain refused resend stays retryable while New chat explicitly starts afresh', async () => {
  const api = standIn({ 'conversation.start': ['drop'] }, { 'conversation.start': ['refuse'] });
  const drawer = await opened(api.client);
  await drawer.model('model-a');
  await drawer.ask('Question A', 'Question A');
  const attempts = identities(api.sent, 'conversation.start');
  expect(attempts).toEqual([attempts[0], attempts[0]]);
  expect(lines().join('\n')).toContain('use New chat to ask it as a new question');
  await drawer.page.click('[data-assistant="new"]');
  await settled();
  await drawer.model('model-b');
  await drawer.ask('Question A');
  const fresh = identities(api.sent, 'conversation.start');
  expect(fresh[2]).not.toBe(fresh[0]);
  expect(bodiesOf(api.bodies, 'conversation.start')[2]?.['model']).toBe('model-b');
  await drawer.select('chat-2');
  await drawer.ask('Question A');
  expect(identities(api.sent, 'conversation.start')[3]).toBe(fresh[0]);
  expect(api.server.size).toBe(2);
});
