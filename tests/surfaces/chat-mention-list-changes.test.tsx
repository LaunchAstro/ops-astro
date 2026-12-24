// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { editedMentions, seedMentions } from '../../apps/web/src/screens/task/mention-bindings.ts';
import {
  ChatComposer,
  type ChatComposerProps,
} from '../../packages/ui/src/surfaces/ChatComposer.tsx';
import { mount, type Mounted } from './mount.tsx';
import { person } from './team-fixture.tsx';

const bell = person('p-bell', 'Alex Bell');
const lane = person('p-lane', 'Alex Lane');
const shaw = person('p-shaw', 'Alex Shaw');
const ford = person('p-ford', 'Alex Ford');
const original = [bell, lane, shaw];

async function openPicker() {
  const onSend = vi.fn<(body: string, ids: readonly string[]) => void>();
  const send = vi.fn<ChatComposerProps['onSend']>((body, bindings) => {
    onSend(
      body,
      bindings.map(({ id }) => id),
    );
  });
  const props: ChatComposerProps = {
    name: 'crew',
    people: original,
    onSend: send,
    waiting: { unsent: [], onResend: vi.fn(), onDiscard: vi.fn() },
    searchTasks: () =>
      Promise.resolve([
        { key: 'T-12', title: 'Proof' },
        { key: 'T-13', title: 'Print' },
      ]),
    translateMentions: editedMentions,
    seedMentions,
  };
  const page = await mount(<ChatComposer {...props} />);
  const field = page.find('textarea');
  if (!(field instanceof HTMLTextAreaElement)) throw new Error('Missing chat input');
  const press = async (key: string, isComposing = false) => {
    await act(() => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true }),
      );
    });
  };
  const update = (people: ChatComposerProps['people']) =>
    page.render(<ChatComposer {...props} people={people} />);
  await page.type('textarea', '@Alex');
  await press('ArrowDown');
  return { page, field, press, update, onSend, send };
}

function highlight(page: Mounted) {
  const id = page.find('textarea')?.getAttribute('aria-activedescendant');
  const options = page.all('[role="option"]');
  return {
    selected: options
      .filter((row) => row.getAttribute('aria-selected') === 'true')
      .map((row) => row.textContent),
    active: options.find((row) => row.id === id)?.textContent,
  };
}

it.each([
  { change: 'unchanged middle', start: lane, people: original, pick: lane },
  { change: 'unchanged last', start: shaw, people: original, pick: shaw },
  { change: 'insert before middle', start: lane, people: [bell, ford, lane, shaw], pick: lane },
  { change: 'reorder middle', start: lane, people: [lane, shaw, bell], pick: lane },
  { change: 'remove before last', start: shaw, people: [lane, shaw], pick: shaw },
  { change: 'remove last choice', start: shaw, people: [bell, lane], pick: lane },
  { change: 'remove middle choice', start: lane, people: [bell, shaw], pick: shaw },
])(
  '$change keeps the highlight, inserted name and mention ID together',
  async ({ start, people, pick }) => {
    const { page, field, press, update, onSend } = await openPicker();
    if (start === shaw) await press('ArrowDown');
    expect(highlight(page)).toEqual({ selected: [start.name], active: start.name });
    await update(people);
    expect(page.all('[role="option"]').map((row) => row.textContent)).toEqual(
      people.map((one) => one.name),
    );
    const shown = highlight(page);
    await press('Enter');
    expect(onSend).not.toHaveBeenCalled();
    expect(page.find('[role="listbox"]')).toBeNull();
    const inserted = field.value;
    await press('Enter');
    expect({ shown, inserted, calls: onSend.mock.calls }).toEqual({
      shown: { selected: [pick.name], active: pick.name },
      inserted: `@${pick.name} `,
      calls: [[`@${pick.name}`, [pick.personId]]],
    });
  },
);

it('typing part of a surname resets the choice to the new match', async () => {
  const { page, field, press, onSend } = await openPicker();
  await page.type('textarea', '@Alex S');
  expect(highlight(page)).toEqual({ selected: ['Alex Shaw'], active: 'Alex Shaw' });
  await press('Enter');
  expect(onSend).not.toHaveBeenCalled();
  expect(field.value).toBe('@Alex Shaw ');
  await press('Enter');
  expect(onSend).toHaveBeenCalledExactlyOnceWith('@Alex Shaw', ['p-shaw']);
});

it('Enter with no matches submits the literal query without a mention', async () => {
  const { page, field, press, update, onSend } = await openPicker();
  await update([person('p-lee', 'Jo Lee')]);
  expect(page.find('[role="listbox"]')?.textContent).toContain('No matches');
  expect(page.all('[role="option"]')).toHaveLength(0);
  expect(field.hasAttribute('aria-activedescendant')).toBe(false);
  await press('Enter');
  expect(onSend).toHaveBeenCalledExactlyOnceWith('@Alex', []);
  expect(field.value).toBe('');
});

it('losing a teammate after picking keeps the words without mentioning a former member', async () => {
  const { field, press, update, onSend } = await openPicker();
  await press('Enter');
  expect(onSend).not.toHaveBeenCalled();
  expect(field.value).toBe('@Alex Lane ');
  await update([bell, shaw]);
  await press('Enter');
  expect(onSend).toHaveBeenCalledExactlyOnceWith('@Alex Lane', []);
});

it('keeps the chosen ID when two people with the same name swap rows', async () => {
  const { page, field, press, update, send } = await openPicker();
  const other = person('p-other', lane.name);
  await update([bell, lane, other]);
  await update([bell, other, lane]);
  const rows = page.all('[role="option"]');
  expect(rows.map((row) => row.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true']);
  expect(field.getAttribute('aria-activedescendant')).toBe(rows[2]?.id);
  await press('Enter');
  expect(send).not.toHaveBeenCalled();
  await press('Enter');
  expect(send).toHaveBeenCalledExactlyOnceWith('@Alex Lane', [
    { id: 'p-lane', name: 'Alex Lane', start: 0, end: 10 },
  ]);
});

it('moves from the new row with the arrows and ignores composition keys', async () => {
  const { page, field, press, update, onSend } = await openPicker();
  await update([shaw, bell, lane]);
  await press('ArrowUp');
  await press('ArrowDown', true);
  await press('Enter', true);
  expect(field.value).toBe('@Alex');
  expect(highlight(page)).toEqual({ selected: [bell.name], active: bell.name });
  await update([ford, lane, bell, shaw]);
  await press('Enter');
  await press('Enter');
  expect(onSend).toHaveBeenCalledExactlyOnceWith('@Alex Bell', ['p-bell']);
});

it('keeps the fallback when the previous teammate returns', async () => {
  const { page, press, update, onSend } = await openPicker();
  await update([bell, shaw]);
  await update(original);
  expect(highlight(page)).toEqual({ selected: [shaw.name], active: shaw.name });
  await press('Enter');
  await press('Enter');
  expect(onSend).toHaveBeenCalledExactlyOnceWith('@Alex Shaw', ['p-shaw']);
});

it('starts again at the first match after an empty list or a cleared query', async () => {
  const { page, field, press, update, onSend } = await openPicker();
  await update([]);
  await press('ArrowDown');
  await update(original);
  expect(highlight(page)).toEqual({ selected: [bell.name], active: bell.name });
  await press('ArrowDown');
  await page.type('textarea', '');
  expect(page.find('[role="listbox"]')).toBeNull();
  expect(field.hasAttribute('aria-activedescendant')).toBe(false);
  await press('Enter');
  expect(onSend).not.toHaveBeenCalled();
  await page.type('textarea', '@');
  expect(highlight(page)).toEqual({ selected: [bell.name], active: bell.name });
  await update([ford, bell, lane, shaw]);
  await press('Enter');
  await press('Enter');
  expect(onSend).toHaveBeenCalledExactlyOnceWith('@Alex Bell', ['p-bell']);
});

it('switches to task suggestions and sends the key without a person', async () => {
  const { page, field, press, onSend } = await openPicker();
  await page.type('textarea', '#Pr');
  expect(highlight(page)).toEqual({ selected: ['T-12 Proof'], active: 'T-12 Proof' });
  await press('ArrowDown');
  await press('Enter');
  expect(field.value).toBe('#T-13 ');
  await press('Enter');
  expect(onSend).toHaveBeenCalledExactlyOnceWith('#T-13', []);
});
