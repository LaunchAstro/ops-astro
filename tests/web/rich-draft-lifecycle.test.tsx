// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, expect, it } from 'vitest';
import { act } from 'react';
import { editorOf } from '../rich-text/editor-control.tsx';
import { create, draft, server, store } from './draft-support.tsx';
import { readDraft, keepDraft, emptyDraft } from '../../apps/web/src/screens/task/task-draft.ts';
import { ADA } from './draft-support.tsx';
import { press, typeInto, unmountAll } from './perspective-support.tsx';
import { DESCRIPTION_BOX, editDescription, saveDescription } from './rich-description-support.tsx';

afterEach(unmountAll);

it('retains unsaved keystrokes on close and never creates the last saved description', async () => {
  const storage = store();
  const { client, sent } = server();
  const { view, outcome } = await draft({ client, storage });
  await typeInto(view, '#panel-draft-name', 'A task');
  await editDescription(view, 'Unsaved new text');
  expect(readDraft(storage, ADA)?.description).toBe('Unsaved new text');
  await create(view);
  expect(sent).toStrictEqual([]);
  expect(view.find('[data-draft-refusal]')?.textContent).toContain('Save the description');
  await view.click('[data-draft="close"]');
  expect(outcome.closed).toBe(1);
  expect(sent).toStrictEqual([]);
  await view.unmount();
  const again = await draft({ client, storage });
  await editDescription(again.view);
  expect(again.view.find(DESCRIPTION_BOX)?.textContent).toBe('Unsaved new text');
  await saveDescription(again.view);
  await create(again.view);
  expect(sent.some((body) => JSON.stringify(body).includes('Unsaved new text'))).toBe(true);
});

it('keeps invalid text locally across close and refuses Create before any command', async () => {
  const storage = store();
  const raw = 'x'.repeat(50_001);
  keepDraft(storage, ADA, { ...emptyDraft(null), title: 'Invalid draft', description: raw });
  const { client, sent } = server();
  const { view } = await draft({ client, storage });
  await create(view);
  expect(sent).toStrictEqual([]);
  expect(view.find('[data-draft-refusal]')?.textContent).toContain('50000');
  await editDescription(view, raw);
  await saveDescription(view);
  await view.click('[data-draft="close"]');
  expect(readDraft(storage, ADA)?.description).toBe(raw);
  expect(sent).toStrictEqual([]);
});

it('Escape restores the saved description locally without submitting the task', async () => {
  const storage = store();
  keepDraft(storage, ADA, {
    ...emptyDraft(null),
    title: 'Kept task',
    description: 'Kept description',
  });
  const { client, sent } = server();
  const { view } = await draft({ client, storage });
  await editDescription(view, 'Discarded text');
  await press(view, DESCRIPTION_BOX, 'Escape');
  expect(readDraft(storage, ADA)?.description).toBe('Kept description');
  expect(sent).toStrictEqual([]);
});

it('creates the saved formatted description without asking for a second save', async () => {
  const { client, sent } = server();
  const { view } = await draft({ client });
  await typeInto(view, '#panel-draft-name', 'A formatted task');
  await editDescription(view, 'A heading');
  await act(() => {
    editorOf(view).commands.toggleHeading({ level: 1 });
  });
  await saveDescription(view);
  await create(view);
  expect(view.find('[data-draft-refusal]')).toBeNull();
  expect(sent.some((body) => JSON.stringify(body).includes('# A heading'))).toBe(true);
});
