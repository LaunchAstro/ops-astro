// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { RichTextEditor } from '../../packages/ui/src/rich-text/RichTextEditor.tsx';
import { mount } from '../surfaces/mount.tsx';

it('opens existing text as an editable document with the mockup toolbar order', async () => {
  const onSave = vi.fn(async () => {});
  const mounted = await mount(
    <RichTextEditor
      value="Old plain text"
      surface="description"
      ariaLabel="Description"
      onSave={onSave}
    />,
  );
  try {
    expect(mounted.all('[contenteditable="true"]')).toHaveLength(1);
    expect(
      mounted.all('[role="toolbar"] button').map((el) => el.getAttribute('aria-label')),
    ).toEqual([
      'Bold',
      'Italic',
      'Underline',
      'Text style',
      'Quote',
      'Bulleted list',
      'Numbered list',
      'Link',
    ]);
    await act(async () => {
      mounted
        .all('[contenteditable="true"]')[0]
        ?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(onSave).not.toHaveBeenCalled();
  } finally {
    await mounted.unmount();
  }
});

it('Escape restores the loaded document and calls cancel without saving', async () => {
  const onSave = vi.fn(async () => {});
  const onCancel = vi.fn();
  const mounted = await mount(
    <RichTextEditor
      value="Original"
      surface="description"
      ariaLabel="Description"
      onSave={onSave}
      onCancel={onCancel}
    />,
  );
  try {
    await act(async () => {
      mounted
        .all('[contenteditable="true"]')[0]
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    expect(mounted.host.textContent).toContain('Original');
  } finally {
    await mounted.unmount();
  }
});
