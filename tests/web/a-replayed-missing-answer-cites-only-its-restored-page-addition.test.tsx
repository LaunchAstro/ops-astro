// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { afterEach, expect, it } from 'vitest';
import { unmountAll } from '../surfaces/mp-7-11-drawer-fixtures.tsx';
import { lines, opened, settled, standIn } from './resend-fixture.tsx';

afterEach(unmountAll);

it('a missing answer replayed into a reopened tab can confirm its restored page addition', async () => {
  const api = standIn(
    { 'conversation.start': ['split-drop'] },
    {},
    {
      reply: () => ({
        answered: true,
        body: 'An answer.',
        cites: [{ href: '/task/T-12', label: 'Synthetic brief' }],
      }),
    },
  );
  const drawer = await opened(api.client);
  await drawer.addPage();
  await drawer.ask('Question A');
  const [id] = api.server.keys();
  if (id === undefined) throw new Error('The question was not committed');
  await drawer.reopen(id);
  api.release();
  await settled();
  await drawer.select('chat-2');
  await drawer.ask('Question B', 'Question A');
  expect(lines()).toContain(
    'note: Read this page into context — every widget on /task/T-12, and nothing else.',
  );
});
