// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { describeFailure } from '../../apps/web/src/records/submit.ts';
import { commandOf } from '../../apps/web/src/screens/team/commands.ts';
import { CHAT_HANDLERS } from '../../packages/core-commands/src/commands/chat-handlers.ts';
import type { CommandContext } from '../../packages/core-commands/src/commands/context.ts';
import { asCallerVisible } from '../../packages/core-commands/src/commands/refusal.ts';
import { declarationOf } from '../../packages/core-wire/src/index.ts';
import type { GroupAction } from '../../packages/ui/src/state/team.ts';
import { ChatCreateDialog } from '../../packages/ui/src/surfaces/ChatDialog.tsx';
import { mount } from './mount.tsx';
import { ME, person } from './team-fixture.tsx';

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

const command = 'chat.start_group';
const context: CommandContext = {
  session: {
    businessId: 'team',
    loginId: 'reader',
    personId: ME,
    actorId: ME,
    roleKey: 'member',
    assurance: { level: 'aal1', signedInAt: null, factorAt: null },
  },
  entryPoint: 'app',
  declaration: declarationOf(command),
  spine: { taskTypeId: 'task', taskStateTypeId: 'state', taskCommentTypeId: undefined, states: [] },
  target: undefined,
  carrier: undefined,
};

// Empty record types stop valid requests immediately after input validation.
async function checkStart(action: GroupAction) {
  const [route, body] = commandOf(action);
  expect(route).toBe(command);
  const empty = { businessId: 'team', query: () => Promise.resolve([]) };
  const answer = await CHAT_HANDLERS[command](empty, context, {
    command,
    operationId: 'create',
    name: body['name'],
    members: body['members'],
    open: body['open'],
  });
  if (!('refusal' in answer)) throw new Error('No record types in this fixture');
  return asCallerVisible(answer.refusal);
}

const field = 'input[name="name"]';
const create = 'form.tmc__new button[type="submit"]';
const everyone = '[aria-label="Visibility"] button:first-child';
const ids = Array.from({ length: 101 }, (_, index) => `p-${String(index)}`);

async function dialog(count: number) {
  const actions: GroupAction[] = [];
  const people = ids.slice(0, count).map((id) => person(id, id));
  const onGroup = (action: GroupAction) => {
    actions.push(action);
  };
  const onClose = vi.fn();
  const show = (because: string | null) => (
    <ChatCreateDialog people={people} onGroup={onGroup} onClose={onClose} because={because} />
  );
  const form = await mount(show(null));
  return { form, actions, show };
}

it('a private group requires two invitees and accepts Launch week', async () => {
  const { form, actions } = await dialog(2);
  await form.type(field, 'Launch week');
  await form.click('[data-pick="p-0"] [role="checkbox"]');
  await form.click(create);
  expect(actions).toEqual([]);
  await form.click('[data-pick="p-1"] [role="checkbox"]');
  await form.click(create);
  expect(actions).toEqual([{ do: 'start', name: 'Launch week', members: ['p-0', 'p-1'] }]);
});

it('a channel can start with no invitees', async () => {
  const { form, actions } = await dialog(2);
  await form.click(everyone);
  await form.type(field, 'launch-week');
  await form.click(create);
  expect(actions).toEqual([{ do: 'start', name: 'launch-week', members: [], open: true }]);
});

it('the channel name field blocks Launch week on Create', async () => {
  const { form, actions } = await dialog(2);
  await form.click(everyone);
  await form.type(field, 'Launch week');
  await form.click(create);
  const input = form.host.querySelector<HTMLInputElement>(field);
  expect(input?.value).toBe('Launch week');
  expect(actions, JSON.stringify({ valid: input?.checkValidity(), actions })).toEqual([]);
});

it('the command rejects Launch week as a channel name but accepts it for a group', async () => {
  const group = { do: 'start', name: 'Launch week', members: ['p-0', 'p-1'] } as const;
  expect(await checkStart({ ...group, open: true })).toMatchObject({
    code: 'FIELD_VALUE_INVALID',
    names: ['name'],
  });
  expect((await checkStart(group)).code).toBe('DEPENDENCY_NOT_LANDED');
});

it.each([
  { open: true, count: 0 },
  { open: true, count: 1 },
  { open: true, count: 100 },
  { open: false, count: 2 },
  { open: false, count: 100 },
])('input validation accepts $count invitees with open=$open', async ({ open, count }) => {
  const members = ids.slice(0, count);
  const answer = await checkStart({ do: 'start', name: 'launch-week', members, open });
  expect(answer.code).toBe('DEPENDENCY_NOT_LANDED');
});

it.each([
  { open: false, count: 0 },
  { open: false, count: 1 },
  { open: false, count: 101 },
  { open: true, count: 101 },
])('the command refuses $count invitees with open=$open', async ({ open, count }) => {
  const members = ids.slice(0, count);
  const answer = await checkStart({ do: 'start', name: 'launch-week', members, open });
  expect(answer).toMatchObject({ code: 'FIELD_VALUE_INVALID', names: ['members'] });
});

it('the alert for 101 channel invitees does not require two people', async () => {
  const { form, actions, show } = await dialog(101);
  await form.click(everyone);
  await form.type(field, 'launch-week');
  expect(form.text()).toContain('Invite people (optional)');
  await act(() => {
    for (const pick of form.host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')) {
      pick.click();
    }
  });
  await form.click(create);
  expect(actions).toEqual([{ do: 'start', name: 'launch-week', members: ids, open: true }]);
  const action = actions[0];
  if (!action) throw new Error('Missing start request');
  const refusal = await checkStart(action);
  expect(refusal).toMatchObject({ code: 'FIELD_VALUE_INVALID', names: ['members'] });
  await form.render(show(describeFailure(refusal)));
  const guidance = form.find('[role="alert"]')?.textContent;
  expect(guidance).toContain('FIELD_VALUE_INVALID (members)');
  expect(guidance).not.toMatch(/two or more|at least (?:two|2)\b/iu);
});

it('keeps an invalid channel editable even on direct submit, then sends the correction once', async () => {
  const { form, actions } = await dialog(1);
  await form.click(everyone);
  await form.click('[data-pick="p-0"] [role="checkbox"]');
  await form.type(field, 'Launch week');
  const input = form.host.querySelector<HTMLInputElement>(field);
  expect(input?.validity.patternMismatch).toBe(true);
  const error = form.find('.field__error');
  expect(input?.getAttribute('aria-describedby')).toBe(error?.id);
  expect(error?.textContent).toMatch(/1 to 80.*letters.*digits.*hyphens/iu);
  await act(() => {
    form
      .find('form.tmc__new')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(actions).toEqual([]);
  expect(input?.value).toBe('Launch week');
  await form.type(field, ' launch-week ');
  expect(input?.checkValidity()).toBe(true);
  expect(form.find('.field__error')).toBeNull();
  await form.click(create);
  expect(actions).toEqual([{ do: 'start', name: 'launch-week', members: ['p-0'], open: true }]);
});

it.each([
  { value: '   ', valid: false },
  { value: 'a_b', valid: false },
  { value: 'a'.repeat(81), valid: false },
  { value: 'Z', valid: true },
  { value: '  LAUNCH-2  ', valid: true },
  { value: ` \t${'X'.repeat(80)}  `, valid: true },
])(
  'channel creation checks the trimmed name "$value" in the field and command',
  async ({ value, valid }) => {
    const { form, actions } = await dialog(0);
    await form.click(everyone);
    await form.type(field, value);
    const input = form.host.querySelector<HTMLInputElement>(field);
    expect(input?.hasAttribute('maxlength')).toBe(false);
    expect(input?.checkValidity()).toBe(valid);
    await form.click(create);
    const start = { do: 'start', open: true, name: value, members: [] } as const;
    expect(actions).toEqual(valid ? [{ ...start, name: value.trim().toLowerCase() }] : []);
    const result = await checkStart(start);
    expect(result.code).toBe(valid ? 'DEPENDENCY_NOT_LANDED' : 'FIELD_VALUE_INVALID');
  },
);

it('keeps a spaced name and the invitees when switching back to a private group', async () => {
  const { form, actions } = await dialog(2);
  await form.type(field, ' Launch week ');
  await form.click('[data-pick="p-0"] [role="checkbox"]');
  await form.click('[data-pick="p-1"] [role="checkbox"]');
  await form.click(everyone);
  await form.click(create);
  expect(actions).toEqual([]);
  await form.click('[aria-label="Visibility"] button:last-child');
  expect(form.host.querySelector<HTMLInputElement>(field)?.checkValidity()).toBe(true);
  expect(form.text()).not.toContain('hyphens');
  await form.click(create);
  expect(actions).toEqual([{ do: 'start', name: 'Launch week', members: ['p-0', 'p-1'] }]);
});

it.each([
  { open: true, count: 100 },
  { open: false, count: 100 },
  { open: false, count: 101 },
])(
  'submits $count selections with open=$open and explains any refusal',
  async ({ open, count }) => {
    const { form, actions, show } = await dialog(count);
    if (open) await form.click(everyone);
    await form.type(field, 'launch-week');
    await act(() => {
      for (const pick of form.host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')) {
        pick.click();
      }
    });
    await form.click(create);
    expect(actions).toEqual([
      {
        do: 'start',
        name: 'launch-week',
        members: ids.slice(0, count),
        ...(open ? { open: true } : {}),
      },
    ]);
    const action = actions[0];
    if (!action) throw new Error('Missing start request');
    const result = await checkStart(action);
    if (count === 100) {
      expect(result.code).toBe('DEPENDENCY_NOT_LANDED');
      return;
    }
    await form.render(show(describeFailure(result)));
    expect(form.find('[role="alert"]')?.textContent).toContain('Invite 2 to 100');
  },
);

it.each([
  { open: false, count: 0 },
  { open: false, count: 1 },
  { open: true, count: 101 },
])('explains the limit for $count invitations with open=$open', async ({ open, count }) => {
  const members = ids.slice(0, count);
  const result = await checkStart({ do: 'start', name: 'launch', open, members });
  const message = describeFailure(result);
  expect(message).toContain(open ? 'optional. Invite up to 100' : 'Invite 2 to 100');
  expect(message).toContain('once and leave yourself out');
});
