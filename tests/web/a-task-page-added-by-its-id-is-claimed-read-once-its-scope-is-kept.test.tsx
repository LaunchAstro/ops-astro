// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A task page added to context by its id (`/task/<uuid>`). The server cites a
// task by its key, which the browser cannot tie to the id, so a cite proves
// the page read only when the question was asked on this addition AND the
// addition's scope write is known kept: the page rode in the start that made
// the conversation, or `conversation.set_scope` answered kept. With the write
// lost, or refused, the question was answered on the conversation's earlier
// task, and its cite never claims the id page read. The operations client is
// a stand-in for the network only.

import { afterEach, expect, it } from 'vitest';
import type { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { AssistantView } from '../../apps/web/src/views/assistant.tsx';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { press, track, unmountAll } from '../surfaces/mp-7-11-drawer-fixtures.tsx';

afterEach(unmountAll);

const CONVERSATION = '33333333-3333-4333-8333-333333333333';
const ID_PAGE = '/task/22222222-2222-4222-8222-222222222222';
const CLAIM = 'Read this page into context';
const ADDING = `Adding ${ID_PAGE} to context`;

type ScopeAnswer = 'kept' | 'lost' | 'refused';

/** Every answer cites one task by its key: this page's when its scope was kept, the earlier one's if not. */
const answer = (n: number) => ({
  answered: true,
  messageId: `m${String(n)}`,
  body: 'About the task.',
  cites: [{ label: 'A task', href: '/task/T-8' }],
});

const applied = (detail: Record<string, unknown>, reply?: unknown) => ({
  ok: true,
  value: { recordId: '', revision: 0, detail, ...(reply === undefined ? {} : { reply }) },
});

const read = async () => await Promise.resolve({ unavailable: true, because: 'not asked here' });

function clientWith(scope: ScopeAnswer): { client: OperationsClient; sent: string[] } {
  const sent: string[] = [];
  let answers = 0;
  const mutate = async (command: string) => {
    sent.push(command);
    await Promise.resolve();
    if (command === 'conversation.set_scope') {
      if (scope === 'lost') return { unavailable: true, because: 'the answer was lost' };
      if (scope === 'refused') {
        return { refused: true, code: 'TRANSITION_NOT_PERMITTED', names: [], fixes: [] };
      }
      return applied({ conversationId: CONVERSATION });
    }
    answers += 1;
    return applied({ conversationId: CONVERSATION }, answer(answers));
  };
  return { client: { read, mutate } as unknown as OperationsClient, sent };
}

async function drawer(client: OperationsClient): Promise<Mounted> {
  return track(
    await mount(
      <AssistantView
        client={client}
        route="agency:task-detail"
        here={ID_PAGE}
        entry={null}
        onClose={() => {}}
      />,
    ),
  );
}

async function ask(page: Mounted, text: string): Promise<void> {
  await page.type('[data-assistant="input"]', text);
  await press(page, '[data-assistant="input"]', 'Enter');
  await settle();
  await settle();
}

async function addPage(page: Mounted): Promise<void> {
  await page.click('[data-assistant="add-page"]');
  await settle();
  await settle();
}

it('a page added before the first question rides in the start, so the answer citing a task claims it read', async () => {
  const { client, sent } = clientWith('kept');
  const page = await drawer(client);
  await addPage(page);
  expect(page.text()).toContain(ADDING);
  await ask(page, 'What is this task?');
  expect(sent[0]).toBe('conversation.start');
  expect(page.text()).toContain(`${CLAIM} — every widget on ${ID_PAGE}, and nothing else.`);
});

it('a page added to a started conversation is claimed read once set_scope answered kept', async () => {
  const { client, sent } = clientWith('kept');
  const page = await drawer(client);
  await ask(page, 'Hello?');
  await addPage(page);
  expect(sent).toContain('conversation.set_scope');
  expect(page.text()).toContain(ADDING);
  await ask(page, 'What is this task?');
  expect(page.text()).toContain(CLAIM);
});

it.each(['lost', 'refused'] as const)(
  'with set_scope %s, an answer citing the earlier task never claims the id page read',
  async (scope) => {
    const { client, sent } = clientWith(scope);
    const page = await drawer(client);
    await ask(page, 'Hello?');
    await addPage(page);
    expect(sent).toContain('conversation.set_scope');
    await ask(page, 'What is this task?');
    expect(page.text()).not.toContain(CLAIM);
  },
);

it('adding the page claims nothing before a question is answered on it', async () => {
  const { client } = clientWith('kept');
  const page = await drawer(client);
  await addPage(page);
  // No question yet: adding claims nothing, a kept scope included.
  expect(page.text()).not.toContain(CLAIM);
});
