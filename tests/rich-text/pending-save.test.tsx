// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable require-await -- React's async act form flushes effects after synchronous events. */
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { RichTextEditor } from '../../packages/ui/src/rich-text/RichTextEditor.tsx';
import { mount } from '../surfaces/mount.tsx';
import { deferredSave, editorOf } from './editor-control.tsx';

it.each(['accepted', 'refused'] as const)(
  'keeps the submitted snapshot read-only until its save is %s',
  async (outcome) => {
    const pending = deferredSave();
    const onSave = vi.fn(() => pending.promise);
    const mounted = await mount(
      <RichTextEditor
        value="Original"
        surface="description"
        ariaLabel="Description"
        onSave={onSave}
      />,
    );
    try {
      await act(async () => {
        editorOf(mounted).commands.selectAll();
        editorOf(mounted).commands.insertContent('Submitted');
        mounted
          .find('[contenteditable]')
          ?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
          );
      });
      expect(onSave).toHaveBeenCalledExactlyOnceWith('Submitted');
      expect(mounted.find('[role="textbox"]')?.getAttribute('contenteditable')).toBe('false');
      expect(mounted.find('[role="textbox"]')?.getAttribute('aria-readonly')).toBe('true');
      expect(mounted.find('[role="toolbar"]')?.hasAttribute('inert')).toBe(true);
      await act(async () => {
        if (outcome === 'accepted') pending.resolve();
        else pending.reject(new Error('Please try again.'));
      });
      expect(mounted.find('[role="textbox"]')?.getAttribute('contenteditable')).toBe('true');
      expect(mounted.find('[role="textbox"]')?.getAttribute('aria-readonly')).toBe('false');
      expect(mounted.find('[role="toolbar"]')?.hasAttribute('inert')).toBe(false);
      expect(mounted.find('[role="textbox"]')?.textContent).toBe('Submitted');
      if (outcome === 'refused')
        expect(mounted.find('.field__error')?.textContent).toBe('Please try again.');
    } finally {
      await mounted.unmount();
    }
  },
);
