// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import type { Mounted } from '../surfaces/mount.tsx';
import { editorOf } from '../rich-text/editor-control.tsx';
import { tick } from './task-page-stub.tsx';
import { pressWith } from './writing-support.tsx';

export const DESCRIPTION_BOX = '[role="textbox"][contenteditable]';
export async function editDescription(view: Mounted, value?: string): Promise<void> {
  if (view.host.querySelector(DESCRIPTION_BOX) === null)
    await view.click('[data-writing="description"] button, [aria-label="Edit description"]');
  for (let at = 0; at < 30 && view.host.querySelector(DESCRIPTION_BOX) === null; at++) {
    // eslint-disable-next-line no-await-in-loop -- await the real lazy editor, not a mock
    await tick();
  }
  if (value === undefined) return;
  await act(() => {
    editorOf(view).commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          ...(value === '' ? {} : { content: [{ type: 'text', text: value }] }),
        },
      ],
    });
  });
}
export const saveDescription = async (view: Mounted): Promise<void> => {
  await pressWith(view, DESCRIPTION_BOX, { key: 'Enter', ctrlKey: true });
  await tick();
};

/** Set up a saved draft description through the actual editor, before Create. */
export async function setDraftDescription(view: Mounted, value: string): Promise<void> {
  await editDescription(view, value);
  await saveDescription(view);
}
