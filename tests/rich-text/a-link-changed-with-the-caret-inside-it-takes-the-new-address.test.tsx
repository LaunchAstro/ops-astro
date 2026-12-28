// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable require-await -- React's async act form flushes effects after synchronous events. */
//
// Changing a link's address with the caret inside it and nothing selected:
// the whole link takes the new address and its words stay as they were, and a
// neighbouring link with another address is untouched. Selecting the whole
// link first already worked; this is the caret alone.

import { act } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { RichTextEditor } from '../../packages/ui/src/rich-text/RichTextEditor.tsx';
import { mount } from '../surfaces/mount.tsx';
import { editorOf } from './editor-control.tsx';

// jsdom has no layout: the focus and scroll transaction gets its missing geometry here.
const geometry = [
  { target: Range.prototype, name: 'getClientRects', value: () => [] },
  { target: Range.prototype, name: 'getBoundingClientRect', value: () => new DOMRect() },
  { target: Element.prototype, name: 'getClientRects', value: () => [] },
].map(({ target, name, value }) => ({
  target,
  name,
  value,
  original: Object.getOwnPropertyDescriptor(target, name),
}));

beforeAll(() => {
  for (const { target, name, value } of geometry) {
    Object.defineProperty(target, name, { configurable: true, value });
  }
});

afterAll(() => {
  for (const { target, name, original } of geometry) {
    if (original === undefined) Reflect.deleteProperty(target, name);
    else Object.defineProperty(target, name, original);
  }
});

const VALUE = '[first words](https://old.example) and [next](https://other.example)';

it('a caret inside a link changes that whole link, words kept, the neighbour untouched', async () => {
  const mounted = await mount(
    <RichTextEditor
      value={VALUE}
      surface="description"
      ariaLabel="Description"
      onSave={vi.fn(async () => {})}
    />,
  );
  try {
    // The caret between "first" and " words", inside the first link, nothing selected.
    await act(async () => {
      editorOf(mounted).commands.setTextSelection(6);
    });
    await mounted.click('button[aria-label="Link"]');
    await mounted.type('input[aria-label="Link address"]', 'https://new.example');
    await act(async () => {
      mounted
        .find('input')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    const links = mounted
      .all('[contenteditable] a')
      .map((a) => [a.textContent, a.getAttribute('href')]);
    expect(links).toEqual([
      ['first words', 'https://new.example'],
      ['next', 'https://other.example'],
    ]);
  } finally {
    await mounted.unmount();
  }
});
