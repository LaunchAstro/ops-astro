// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { RichTextEditor } from '../../packages/ui/src/rich-text/RichTextEditor.tsx';
import { mount, press, unmountAll } from '../web/perspective-support.tsx';
import { pressWith } from '../web/writing-support.tsx';
import { editorOf, deferredSave } from './editor-control.tsx';

afterEach(unmountAll);

it('reports current unsaved text, pending save, acceptance and Escape synchronously', async () => {
  const changes: { value: string; dirty: boolean; valid: boolean; saving: boolean }[] = [];
  const saving = deferredSave();
  const view = await mount(
    <RichTextEditor
      value="Kept"
      surface="description"
      ariaLabel="Description"
      onDraftChange={(value, status) => {
        changes.push({ value, ...status });
      }}
      onSave={() => saving.promise}
    />,
  );
  expect(changes.at(-1)).toMatchObject({ value: 'Kept', dirty: false, valid: true, saving: false });
  await act(() => {
    editorOf(view).commands.selectAll();
    editorOf(view).commands.insertContent('Typed');
  });
  expect(changes.at(-1)).toMatchObject({ value: 'Typed', dirty: true, valid: true, saving: false });
  await pressWith(view, '[role="textbox"]', { key: 'Enter', ctrlKey: true });
  expect(changes.at(-1)).toMatchObject({ value: 'Typed', dirty: true, saving: true });
  await act(async () => {
    saving.resolve();
    await saving.promise;
  });
  expect(changes.at(-1)).toMatchObject({ value: 'Typed', dirty: false, saving: false });
  await act(() => {
    editorOf(view).commands.insertContent('discarded');
  });
  await press(view, '[role="textbox"]', 'Escape');
  expect(changes.at(-1)).toMatchObject({
    value: 'Typed',
    dirty: false,
    valid: true,
    saving: false,
  });
});

it('reports invalid saved input verbatim and invalid edits without submitting or truncating', async () => {
  const raw = 'x'.repeat(50_001);
  const changes: { value: string; valid: boolean }[] = [];
  let saves = 0;
  const view = await mount(
    <RichTextEditor
      value={raw}
      surface="description"
      ariaLabel="Description"
      onDraftChange={(value, status) => {
        changes.push({ value, valid: status.valid });
      }}
      onSave={() => {
        saves++;
        return Promise.resolve();
      }}
    />,
  );
  expect(changes.at(-1)).toEqual({ value: raw, valid: false });
  await act(() => {
    editorOf(view).commands.selectAll();
    editorOf(view).commands.insertContent('y'.repeat(50_001));
  });
  expect(changes.at(-1)?.value).toHaveLength(50_001);
  expect(changes.at(-1)?.valid).toBe(false);
  await pressWith(view, '[role="textbox"]', { key: 'Enter', ctrlKey: true });
  expect(saves).toBe(0);
});

it('emits nothing after the owner unmounts during a pending save', async () => {
  const changes: string[] = [];
  const saving = deferredSave();
  const view = await mount(
    <RichTextEditor
      value="Kept"
      surface="description"
      ariaLabel="Description"
      onDraftChange={(value) => {
        changes.push(value);
      }}
      onSave={() => saving.promise}
    />,
  );
  await act(() => {
    editorOf(view).commands.insertContent('Changed');
  });
  await pressWith(view, '[role="textbox"]', { key: 'Enter', ctrlKey: true });
  await view.unmount();
  const count = changes.length;
  await act(async () => {
    saving.resolve();
    await saving.promise;
  });
  expect(changes).toHaveLength(count);
});

it('reports newer pristine values and preserves typing across an ordinary reread', async () => {
  const changes: { value: string; dirty: boolean }[] = [];
  const props = {
    surface: 'description' as const,
    ariaLabel: 'Description',
    onSave: () => Promise.resolve(),
    onDraftChange: (value: string, status: { dirty: boolean }) => {
      changes.push({ value, dirty: status.dirty });
    },
  };
  const view = await mount(<RichTextEditor {...props} value="First" />);
  await view.render(<RichTextEditor {...props} value="Second" />);
  expect(changes.at(-1)).toEqual({ value: 'Second', dirty: false });
  await act(() => {
    editorOf(view).commands.selectAll();
    editorOf(view).commands.insertContent('Typing');
  });
  await view.render(<RichTextEditor {...props} value="Third" />);
  expect(changes.at(-1)).toEqual({ value: 'Typing', dirty: true });
  await press(view, '[role="textbox"]', 'Escape');
  expect(changes.at(-1)).toEqual({ value: 'Third', dirty: false });
});

it('reports a newer heading as pristine after the editor normalises its document', async () => {
  const changes: { value: string; dirty: boolean }[] = [];
  const props = {
    surface: 'description' as const,
    ariaLabel: 'Description',
    onSave: () => Promise.resolve(),
    onDraftChange: (value: string, status: { dirty: boolean }) => {
      changes.push({ value, dirty: status.dirty });
    },
  };
  const view = await mount(<RichTextEditor {...props} value="# First" />);
  await view.render(<RichTextEditor {...props} value="# Second" />);
  expect(changes.at(-1)).toEqual({ value: '# Second', dirty: false });
});
