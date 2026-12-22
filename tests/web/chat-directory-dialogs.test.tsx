// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { beforeAll, expect, it, vi } from 'vitest';
import type { ChatConversationsResult } from '../../packages/core-wire/src/index.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { useChatDirectory } from '../../apps/web/src/screens/team/chat-directory.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { GROUP } from '../surfaces/team-chat-stand-in.ts';
import { addPick } from '../surfaces/team-fixture.tsx';
import { denied, directory, operations } from './team-away-shell.tsx';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

function manager() {
  const api = operations();
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const response = await api.fetch(url, init);
    if (!String(url).endsWith('/chat/conversations')) return response;
    const list = (await response.json()) as ChatConversationsResult;
    const room = list.conversations.find((row) => row.conversationId === GROUP);
    if (!room) throw new Error('Missing group fixture');
    Object.assign(room, { kind: 'channel', name: 'studio', canManage: true, members: ['p-me'] });
    return Response.json(list);
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { ...api, client };
}

function frame(client: OperationsClient, address: string) {
  const props = { client, grantKey: 'alpha:me' };
  return (
    <ChatListProvider {...props}>
      <main>
        <ChatScreen {...props} address={address} storage={null} navigate={() => {}} />
      </main>
      <aside>
        <TeamScreen {...props} />
      </aside>
    </ChatListProvider>
  );
}

const form = 'dialog.chat-dialog';
const nameField = 'dialog input[name="name"]';
const add = 'dialog .tmc__adding .sel__value';
const submit = 'dialog button[type="submit"]';
const draft = 'studio-events';
const forms = [
  {
    kind: 'create',
    title: 'Create a channel',
    expected: { name: draft, picks: ['p-bo', 'p-cy'], add: null },
  },
  {
    kind: 'people',
    title: 'People in #studio',
    expected: { name: null, picks: [], add: 'Cy Tran' },
  },
] as const;

function state(m: Mounted) {
  return {
    open: m.host.querySelector(form)?.hasAttribute('open') ?? false,
    name: m.host.querySelector<HTMLInputElement>(nameField)?.value ?? null,
    picks: m
      .all('dialog [data-pick] [aria-checked="true"]')
      .map((item) => item.closest('label')?.dataset['pick']),
    add: m.host.querySelector(add)?.textContent ?? null,
    disabled: m.host.querySelector<HTMLButtonElement>(submit)?.disabled ?? null,
  };
}

async function pendingDialog(which: (typeof forms)[number]) {
  const api = manager();
  const m = await mount(frame(api.client, `/chat?conversation=${GROUP}`));
  expect(m.find('main .chat-page')?.textContent).toContain('words g1');
  expect(api.counts.directory).toBe(1);
  expect(m.host.querySelector(form)).toBeNull();
  // A modal blocks the dock. Start the refresh before opening the dialog.
  await m.click('aside .tmc__set');
  await m.type('aside input[name="reason"]', 'Lunch');
  await m.click('aside .tmc__me button[type="submit"]');
  expect(api.saves).toEqual([{ state: 'away', reason: 'Lunch' }]);
  expect(api.counts.directory).toBe(2);
  expect(m.find('aside .readstate[aria-busy="true"]')).not.toBeNull();
  if (which.kind === 'create') {
    await m.render(frame(api.client, '/chat?create=channel'));
    expect(state(m)).toEqual({ open: true, name: '', picks: [], add: null, disabled: true });
    await m.type(nameField, draft);
    await m.click('dialog [data-pick="p-bo"] button');
    await m.click('dialog [data-pick="p-cy"] button');
  } else {
    await m.click('main .intro__acts button');
    expect(m.host.querySelector(add)?.textContent).toBe('Bo Reyes');
    await addPick(m, 'Cy Tran');
  }
  expect(m.find('main .readstate[aria-busy="true"] dialog h2')?.textContent).toBe(which.title);
  const expected = { ...which.expected, open: true, disabled: false };
  expect(state(m)).toEqual(expected);
  expect(api.writes).toEqual([]);
  expect(api.counts).toEqual({ directory: 2, lists: 1, group: 1, direct: 1 });
  return { m, api, expected, reads: { ...api.counts } };
}

it.for(forms)(
  'F1 $kind keeps unsent inputs when the directory succeeds',
  async (which, { task }) => {
    const { m, api, expected, reads } = await pendingDialog(which);
    const pending = state(m);
    await api.release(directory(true));
    Object.assign(task.meta, { pending, success: state(m) });
    expect(m.find('aside')?.textContent).toContain('You are away: Lunch');
    expect(m.find('main .readstate[aria-busy="true"]')).toBeNull();
    expect(state(m)).toEqual(expected);
    expect(api.counts).toEqual(reads);
    expect(api.writes).toEqual([]);
  },
);

it.for(forms)('F1 $kind withdraws the form on directory refusal', async (which, { task }) => {
  const { m, api, reads } = await pendingDialog(which);
  const pending = state(m);
  await api.release(denied());
  Object.assign(task.meta, { pending, refused: state(m) });
  expect(m.find('main [data-refusal="SCOPE_NOT_GRANTED"]')).not.toBeNull();
  expect(m.find('aside [data-refusal="SCOPE_NOT_GRANTED"]')).not.toBeNull();
  expect(m.find('[data-outcome="unavailable"]')).toBeNull();
  expect(m.host.querySelector(form)).toBeNull();
  expect(m.find('.chat-page')).toBeNull();
  expect(m.host.innerHTML).not.toContain(draft);
  expect(m.text()).not.toContain('Cy Tran');
  expect(m.text()).not.toContain('words g1');
  expect(api.counts).toEqual(reads);
  expect(api.writes).toEqual([]);
});

it.for(forms)(
  'F1 $kind keeps inputs across a directory 503 and recovery',
  async (which, { task }) => {
    const { m, api, expected, reads } = await pendingDialog(which);
    const pending = state(m);
    await api.release(new Response(null, { status: 503 }));
    const outage = state(m);
    Object.assign(task.meta, { pending, outage });
    expect(m.find('main [data-outcome="unavailable"]')?.textContent).toContain(
      'The team could not be read.',
    );
    expect(m.find('[data-refusal]')).toBeNull();
    expect(api.counts).toEqual(reads);
    expect(api.writes).toEqual([]);
    await m.click('aside [data-outcome="unavailable"] button');
    const recovered = state(m);
    Object.assign(task.meta, { recovered, reads: api.counts });
    expect(m.find('aside')?.textContent).toContain('You are away: Lunch');
    expect(m.find('[data-outcome="unavailable"]')).toBeNull();
    expect(m.find('dialog h2')?.textContent).toBe(which.title);
    expect(api.counts).toEqual({ ...reads, directory: 3 });
    expect(api.writes).toEqual([]);
    expect({ outage, recovered }).toEqual({
      outage: { ...expected, disabled: true },
      recovered: expected,
    });
  },
);

it.for(forms)('F1 $kind blocks changes and can retry inside the same modal', async (which) => {
  const { m, api, expected, reads } = await pendingDialog(which);
  const dialog = m.host.querySelector(form);
  await api.release(new Response(null, { status: 503 }));
  expect(m.host.querySelector(form)).toBe(dialog);
  expect(dialog?.textContent).not.toContain('Bo Reyes');
  expect(m.find('dialog [role="option"]')).toBeNull();
  expect(m.find('dialog .tmc__remove')).toBeNull();
  if (which.kind === 'create') {
    expect(m.all('dialog [data-pick] button:disabled')).toHaveLength(2);
    expect(dialog?.textContent).not.toContain('Cy Tran');
  } else {
    expect(m.host.querySelector(add)?.closest('[hidden]')).not.toBeNull();
    expect(m.host.querySelector('dialog .sel__btn')).toHaveProperty('disabled', true);
  }
  const pending = m.host.querySelector('dialog form');
  expect(pending).not.toBeNull();
  pending?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  expect(api.writes).toEqual([]);
  await m.click('dialog [aria-label="Retry teammate names"]');
  expect(m.host.querySelector(form)).toBe(dialog);
  expect(state(m)).toEqual(expected);
  expect(api.counts).toEqual({ ...reads, directory: 3 });
  expect(api.writes).toEqual([]);
});

it.for(forms)('F1 $kind drops a removed pick and offers the refreshed names', async (which) => {
  const { m, api, reads } = await pendingDialog(which);
  await api.release(
    Response.json({
      ok: true,
      you: 'p-me',
      people: [
        { personId: 'p-me', name: 'Ana Bell', availability: null },
        { personId: 'p-bo', name: 'Bo North', availability: null },
        { personId: 'p-di', name: 'Di West', availability: null },
      ],
    }),
  );
  expect(m.find('dialog')?.textContent).not.toContain('Cy Tran');
  expect(state(m)).toMatchObject({ open: true, disabled: true });
  if (which.kind === 'create') {
    expect(state(m)).toMatchObject({ name: draft, picks: ['p-bo'] });
    expect(m.find('dialog [data-pick="p-bo"]')?.textContent).toContain('Bo North');
    await m.click('dialog [data-pick="p-di"] button');
    expect(state(m).picks).toEqual(['p-bo', 'p-di']);
  } else {
    expect(state(m).add).toBe('');
    await addPick(m, 'Di West');
    expect(state(m).add).toBe('Di West');
  }
  expect(state(m).disabled).toBe(false);
  expect(api.writes).toEqual([]);
  expect(api.counts).toEqual(reads);
});

function ReloadDirectory(props: { readonly client: OperationsClient; readonly grantKey: string }) {
  const team = useChatDirectory(props);
  return (
    <button data-refresh onClick={team.reload}>
      Refresh directory
    </button>
  );
}

it('keeps description text through a directory outage but forgets it after refusal', async () => {
  const api = manager();
  const props = { client: api.client, grantKey: 'alpha:me' };
  const address = `/chat?conversation=${GROUP}`;
  const m = await mount(
    <ChatListProvider {...props}>
      <ChatScreen {...props} address={address} storage={null} navigate={() => {}} />
      <ReloadDirectory {...props} />
    </ChatListProvider>,
  );
  const field = 'dialog[open] textarea';
  await m.click('.intro > button');
  await m.type(field, 'Unsent description');
  const editor = m.host.querySelector(field);
  const read = vi.spyOn(api.client, 'read');
  read.mockResolvedValueOnce({ unavailable: true, because: 'Offline' });
  await m.click('[data-refresh]');
  expect(read).toHaveBeenCalledExactlyOnceWith('team.list', {});
  expect(m.find('[data-outcome="unavailable"]')).not.toBeNull();
  expect(m.host.querySelector(field)).toBe(editor);
  expect(editor).toHaveProperty('value', 'Unsent description');
  await m.click('[data-refresh]');
  expect(m.find('[data-outcome="unavailable"]')).toBeNull();
  expect(m.host.querySelector(field)).toBe(editor);
  expect(editor).toHaveProperty('value', 'Unsent description');
  api.state.refuseDirectory = true;
  await m.click('[data-refresh]');
  expect(m.find('[data-refusal="SCOPE_NOT_GRANTED"]')).not.toBeNull();
  expect(m.host.querySelector(field)).toBeNull();
  api.state.refuseDirectory = false;
  await m.click('[data-refresh]');
  expect(m.find('.chat-page')).not.toBeNull();
  expect(m.host.querySelector(field)).toBeNull();
  await m.click('.intro > button');
  expect(m.host.querySelector(field)).toHaveProperty('value', '');
  expect(api.writes).toEqual([]);
  read.mockRestore();
});
