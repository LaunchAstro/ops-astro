// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable require-await -- React's async act form flushes effects after synchronous events. */
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { mount } from '../surfaces/mount.tsx';

const loading = vi.hoisted(() => {
  let release: () => void = vi.fn();
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
});
vi.mock('../../packages/ui/src/rich-text/RichTextEditor.tsx', async () => {
  await loading.ready;
  return { RichTextEditor: () => <span data-loaded-editor="">Loaded</span> };
});
import { RichTextEditorLazy } from '../../packages/ui/src/rich-text/RichTextEditorLazy.tsx';

it('blur while loading does not save, and Escape keeps the read fallback after the chunk arrives', async () => {
  const onSave = vi.fn(async () => {});
  const onCancel = vi.fn();
  const mounted = await mount(
    <RichTextEditorLazy
      value="**Existing words**"
      surface="description"
      ariaLabel="Description"
      onSave={onSave}
      onCancel={onCancel}
    />,
  );
  try {
    expect(mounted.find('[data-rich-text-loading] strong')?.textContent).toBe('Existing words');
    await act(async () => {
      mounted
        .find('[data-rich-text-loading]')
        ?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => {
      mounted
        .find('[data-rich-text-loading]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledOnce();
    await act(async () => {
      loading.release();
    });
    expect(mounted.find('[data-loaded-editor]')).toBeNull();
    expect(mounted.find('[data-rich-text-loading]')?.getAttribute('aria-busy')).toBe('false');
    expect(onSave).not.toHaveBeenCalled();
  } finally {
    await mounted.unmount();
  }
});
