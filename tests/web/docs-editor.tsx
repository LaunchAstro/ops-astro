/* eslint-disable require-await -- React act flushes effects through its async form. */
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect } from 'vitest';
import type { Mounted } from '../surfaces/mount.tsx';
import { editorOf } from '../rich-text/editor-control.tsx';
import { parseEditorMarkdown } from '../../packages/ui/src/rich-text/bridge.ts';

/** Wait for the lazy editor, then change its real document through Tiptap. */
export async function typeDocs(view: Mounted, markdown: string): Promise<void> {
  await expect.poll(() => view.find('[contenteditable="true"]')).not.toBeNull();
  await act(async () => {
    const editor = editorOf(view);
    editor.commands.setContent(parseEditorMarkdown(editor.state.schema, markdown).toJSON());
  });
}

export const docsText = (view: Mounted): string | null =>
  view.find('[contenteditable]')?.textContent ?? null;
