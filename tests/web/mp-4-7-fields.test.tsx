// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-4-7, the dock task panel's two fields (CS-4.23, CS-4.24, DP-34, DP-35):
// each writes its text whole through `task.update` against the revision it
// was read at. Leaving the field or Ctrl/Cmd+Enter saves a change, Escape
// puts the saved text back, an emptied field clears the value, and a refused
// save keeps the typing and quotes the server.

import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { BriefField, DescriptionField } from '../../apps/web/src/screens/task/Writing.tsx';
import type { Mounted } from '../surfaces/mount.tsx';
import { TASK_ID, tick } from './task-page-stub.tsx';
import { mount, press, typeInto, unmountAll } from './perspective-support.tsx';
import { DESCRIPTION_BOX, editDescription, saveDescription } from './rich-description-support.tsx';
import { BRIEF, blur, field, pressWith, settleWrites } from './writing-support.tsx';

afterEach(async () => {
  await unmountAll();
});

const EDIT_DESCRIPTION = '[data-writing="description"] button';

function expectUnfocusedEmptyDescription(view: Mounted): void {
  const box = view.host.querySelector(DESCRIPTION_BOX);
  expect(box?.textContent).toBe('');
  expect(document.activeElement).not.toBe(box);
}

async function cancelDescription(view: Mounted, target: string): Promise<void> {
  const box = view.host.querySelector<HTMLElement>(DESCRIPTION_BOX);
  await act(() => box?.focus());
  expect(document.activeElement).toBe(box);
  await press(view, DESCRIPTION_BOX, 'Escape');
  expect(document.activeElement).toBe(view.host.querySelector(target));
}

it('keeps focus on Escape in an empty description and holds the revision only while typing', async () => {
  const { sent, client, onSaved } = field();
  const show = (revision: number, recordId = TASK_ID) => (
    <DescriptionField
      client={client}
      recordId={recordId}
      revision={revision}
      value={null}
      onSaved={onSaved}
    />
  );
  const view = await mount(show(2));
  for (let attempt = 0; attempt < 50 && !view.host.querySelector(DESCRIPTION_BOX); attempt++) {
    // eslint-disable-next-line no-await-in-loop -- flush the real lazy import
    await tick();
  }
  expectUnfocusedEmptyDescription(view);
  expect(view.text()).not.toContain('Edit description');
  await cancelDescription(view, DESCRIPTION_BOX);
  await editDescription(view, 'Discard this');
  await cancelDescription(view, DESCRIPTION_BOX);
  expect(view.host.querySelector(DESCRIPTION_BOX)?.textContent).toBe('');
  await view.render(show(3));
  expect(sent).toStrictEqual([]);
  await editDescription(view, 'Publish this');
  await view.render(show(4));
  await blur(view, DESCRIPTION_BOX);
  await settleWrites();
  expect(sent).toMatchObject([{ expectedRevision: 3, fields: { description: 'Publish this' } }]);
  expect(view.text()).toContain('Edit description');
  expect(view.text()).toContain('Publish this');
  expect(document.activeElement).not.toBe(view.host.querySelector(EDIT_DESCRIPTION));

  await view.render(show(6));
  expectUnfocusedEmptyDescription(view);
  await cancelDescription(view, DESCRIPTION_BOX);
  await view.render(show(1, 'another-task'));
  expectUnfocusedEmptyDescription(view);
  expect(sent).toHaveLength(1);
});

describe('MP-4-7 CS-4.24 write the rich description', () => {
  it('uses the shared editor and saves on leaving at the revision editing started from', async () => {
    const { sent, saved, client, onSaved } = field();
    const view = await mount(
      <DescriptionField
        client={client}
        recordId={TASK_ID}
        revision={4}
        value="old"
        onSaved={onSaved}
      />,
    );
    await editDescription(view, 'Fix the pacing.');
    await blur(view, DESCRIPTION_BOX);
    await settleWrites();
    expect(sent).toMatchObject([
      { recordId: TASK_ID, expectedRevision: 4, fields: { description: 'Fix the pacing.' } },
    ]);
    expect(saved).toHaveLength(1);
  });

  it('Escape focuses Edit description and Cmd+Enter saves a later edit', async () => {
    const { sent, client, onSaved } = field();
    const view = await mount(
      <DescriptionField
        client={client}
        recordId={TASK_ID}
        revision={4}
        value="old"
        onSaved={onSaved}
      />,
    );
    await editDescription(view);
    await cancelDescription(view, EDIT_DESCRIPTION);
    await editDescription(view, 'typed');
    await cancelDescription(view, EDIT_DESCRIPTION);
    expect(view.find('[data-writing="description"] .md')?.textContent).toBe('old');
    expect(sent).toStrictEqual([]);
    await editDescription(view, 'sent');
    await pressWith(view, DESCRIPTION_BOX, { key: 'Enter', metaKey: true });
    await settleWrites();
    expect(sent).toMatchObject([{ fields: { description: 'sent' } }]);
  });
});

describe('Rich description clearing and refusal', () => {
  it('does not rewrite an unchanged legacy value and clears an emptied value', async () => {
    const { sent, client, onSaved } = field();
    const view = await mount(
      <DescriptionField
        client={client}
        recordId={TASK_ID}
        revision={4}
        value="__old__\n"
        onSaved={onSaved}
      />,
    );
    await editDescription(view);
    await blur(view, DESCRIPTION_BOX);
    await settleWrites();
    expect(sent).toStrictEqual([]);
    await editDescription(view, '');
    await saveDescription(view);
    await settleWrites();
    expect(sent).toMatchObject([{ fields: { description: null } }]);
  });

  it('a refused save retains the document and quotes the server', async () => {
    const { saved, client, onSaved } = field({
      status: 403,
      body: {
        refused: true,
        code: 'SCOPE_NOT_GRANTED',
        names: ['task:write'],
        fixes: ['Ask for write on this task.'],
      },
    });
    const view = await mount(
      <DescriptionField
        client={client}
        recordId={TASK_ID}
        revision={4}
        value="old"
        onSaved={onSaved}
      />,
    );
    await editDescription(view, 'mine');
    await saveDescription(view);
    await settleWrites();
    expect(view.host.querySelector(DESCRIPTION_BOX)?.textContent).toBe('mine');
    expect(view.find('.field__error')?.textContent).toContain('SCOPE_NOT_GRANTED');
    expect(saved).toStrictEqual([]);
  });
});

describe('MP-4-7 CS-4.23 write the agent brief', () => {
  it('the brief field writes agent_brief, whole, on leaving it', async () => {
    const { sent, saved, client, onSaved } = field();
    const view = await mount(
      <BriefField client={client} recordId={TASK_ID} revision={7} value={null} onSaved={onSaved} />,
    );
    await typeInto(view, 'textarea[data-writing="brief"]', BRIEF);
    await blur(view, 'textarea[data-writing="brief"]');
    await settleWrites();
    expect(sent).toMatchObject([
      { recordId: TASK_ID, expectedRevision: 7, fields: { agent_brief: BRIEF } },
    ]);
    expect(Object.keys((sent[0]?.['fields'] ?? {}) as object)).toStrictEqual(['agent_brief']);
    expect(saved).toHaveLength(1);
  });
});
