// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable require-await -- React act flushes effects through its async form. */
import { act, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { RichTextEditor } from '../../packages/ui/src/rich-text/RichTextEditor.tsx';
import { mount } from '../surfaces/mount.tsx';
import { editorOf } from './editor-control.tsx';

it('a host retains every draft update and explicitly saves it after receiving its own value', async () => {
  const onSave = vi.fn(async () => {});
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState('# Plan');
    const controlled = {
      saveOnBlur: false,
      onChange: (text: string) => {
        onChange(text);
        setValue(text);
      },
    };
    return (
      <RichTextEditor
        value={value}
        surface="docs_page"
        ariaLabel="Document"
        onSave={onSave}
        {...controlled}
      />
    );
  }
  const view = await mount(<Host />);
  await act(async () => {
    editorOf(view).commands.setContent({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Plan' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Draft' }] },
      ],
    });
  });
  expect(onChange).toHaveBeenLastCalledWith('# Plan\n\nDraft');
  await act(async () => {
    view.find('[contenteditable]')?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  expect(onSave).not.toHaveBeenCalled();
  await act(async () => {
    view
      .find('[contenteditable]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  });
  expect(onSave).toHaveBeenCalledExactlyOnceWith('# Plan\n\nDraft');
});

it('host draft custody retains over-limit typing while a save still refuses it', async () => {
  const onChange = vi.fn();
  const onSave = vi.fn(async () => {});
  const controlled = { onChange, saveOnBlur: false };
  const view = await mount(
    <RichTextEditor
      value="Original"
      surface="docs_page"
      ariaLabel="Document"
      onSave={onSave}
      {...controlled}
    />,
  );
  const text = 'x'.repeat(200_001);
  await act(async () => {
    editorOf(view).commands.setContent({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
  });
  expect(onChange).toHaveBeenLastCalledWith(text);
  await act(async () => {
    view
      .find('[contenteditable]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  });
  expect(onSave).not.toHaveBeenCalled();
  expect(view.find('[contenteditable]')?.textContent).toBe(text);
  expect(view.text()).toContain('200000');
});
