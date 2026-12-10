// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The drawer's note for a task page added to context. Adding it claims
// nothing: the note says the page is being added. Only an answer that cites
// the page's task (the server cites exactly what that call read) claims it
// read, so a client's task, one the person cannot read, or one that is gone
// is never claimed read, and its refusal says it couldn't be read. The
// operations client is a stand-in for the network only; the server's side is
// proven in `tests/api/a-task-page-added-to-context-reaches-the-answer-as-its-scope-would.test.ts`.

import { afterEach, expect, it } from 'vitest';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { AssistantView } from '../../apps/web/src/views/assistant.tsx';
import { mount, settle } from '../surfaces/mount.tsx';
import { press, track, unmountAll } from '../surfaces/mp-7-11-drawer-fixtures.tsx';

afterEach(unmountAll);

const CONVERSATION = '33333333-3333-4333-8333-333333333333';
const CLAIM = 'Read this page into context';
const REFUSED = {
  answered: false,
  code: 'CLIENT_MODEL_USE_OFF',
  words: 'Models are off for this material until a local model is available, so nothing was sent.',
};

/** The drawer on task page `here`, every question answered with `reply`. */
async function drawerOn(here: string, reply: Readonly<Record<string, unknown>>) {
  const client = {
    read: async () => await Promise.resolve({ unavailable: true, because: 'not asked here' }),
    mutate: async () =>
      await Promise.resolve({
        ok: true,
        value: { recordId: '', revision: 0, detail: { conversationId: CONVERSATION }, reply },
      }),
  } as unknown as OperationsClient;
  const page = track(
    await mount(
      <AssistantView
        client={client}
        route="agency:task-detail"
        here={here}
        entry={null}
        onClose={() => {}}
      />,
    ),
  );
  await page.click('[data-assistant="add-page"]');
  await settle();
  const ask = async (text: string): Promise<void> => {
    await page.type('[data-assistant="input"]', text);
    await press(page, '[data-assistant="input"]', 'Enter');
    await settle();
    await settle();
  };
  return { page, ask };
}

it('an unreadable task page added to context is never claimed read, and its refusal says it could not be read', async () => {
  const { page, ask } = await drawerOn('/task/T-9', REFUSED);
  expect(page.text()).not.toContain(CLAIM);
  expect(page.text()).toContain('Adding /task/T-9 to context');
  await ask('What is this task?');
  expect(page.text()).not.toContain(CLAIM);
  expect(page.text()).toContain('This page couldn’t be read into context');
});

it('a readable task page is claimed read once the answer cites its task', async () => {
  const cites = [{ label: 'Plan the launch', href: '/task/T-9' }];
  const { page, ask } = await drawerOn('/task/T-9', {
    answered: true,
    messageId: 'm1',
    body: 'It plans the launch.',
    cites,
  });
  expect(page.text()).not.toContain(CLAIM);
  await ask('What is this task?');
  expect(page.text()).toContain(`${CLAIM} — every widget on /task/T-9, and nothing else.`);
  expect(page.text()).not.toContain('Adding /task/T-9 to context');
});

it('a task page spelt with an encoded key is claimed read by the cite of that key', async () => {
  const cites = [{ label: 'Plan the launch', href: '/task/T-9' }];
  const { page, ask } = await drawerOn('/task/%54-9', {
    answered: true,
    messageId: 'm1',
    body: 'It plans the launch.',
    cites,
  });
  await ask('What is this task?');
  expect(page.text()).toContain(CLAIM);
});

it('a task page added by its id is not claimed read by an answer citing a task by key', async () => {
  const cites = [{ label: 'The earlier page', href: '/task/T-8' }];
  const { page, ask } = await drawerOn('/task/22222222-2222-4222-8222-222222222222', {
    answered: true,
    messageId: 'm1',
    body: 'It plans the launch.',
    cites,
  });
  await ask('What is this task?');
  expect(page.text()).not.toContain(CLAIM);
  expect(page.text()).toContain('Adding /task/22222222-2222-4222-8222-222222222222 to context');
});

it('an answer that cites no task of the added page claims nothing', async () => {
  const { page, ask } = await drawerOn('/task/T-9', {
    answered: true,
    messageId: 'm1',
    body: 'Here is something else.',
    cites: [{ label: 'Another task', href: '/task/T-8' }],
  });
  await ask('What is this task?');
  expect(page.text()).not.toContain(CLAIM);
  expect(page.text()).toContain('Adding /task/T-9 to context');
});
