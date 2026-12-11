// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable require-await -- React's async act form flushes effects after synchronous events. */
/* eslint-disable no-await-in-loop -- each event depends on the preceding editor selection and document. */
/* eslint-disable max-lines -- related toolbar and save lifecycle cases share the actual editor harness. */
import { act } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { RichTextEditor } from '../../packages/ui/src/rich-text/RichTextEditor.tsx';
import { mount } from '../surfaces/mount.tsx';
import { editorOf, deferredSave } from './editor-control.tsx';
import { GOOGLE_DOCS, WORD } from './paste-fixtures.ts';

// jsdom has no layout. Keep the real focus/scroll transaction and supply its
// missing geometry locally; browser tests still measure actual rectangles.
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

it('focuses and scrolls the real editor selection without asynchronous layout errors', async () => {
  const onSave = vi.fn(async () => {});
  const mounted = await mount(
    <RichTextEditor value="Words" surface="description" ariaLabel="Description" onSave={onSave} />,
  );
  try {
    await act(async () => {
      editorOf(mounted).commands.focus();
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      });
    });
    expect(document.activeElement).toBe(mounted.find('[contenteditable]'));
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Words');
    expect(onSave).not.toHaveBeenCalled();
  } finally {
    await mounted.unmount();
  }
});

it.each([
  [GOOGLE_DOCS, '## Plan\n\nNormal ***bold italic*** ++underline++\n\n- First\n  - Nested'],
  [WORD, '# Plan\n\n**Bold** *italic*\n\n1. First\n   1. Nested\n2. Second'],
])(
  'pastes office clipboard HTML through the real editor and saves canonical Markdown',
  async (html, expected) => {
    const onSave = vi.fn(async () => {});
    const mounted = await mount(
      <RichTextEditor value="" surface="description" ariaLabel="Description" onSave={onSave} />,
    );
    try {
      await act(async () => {
        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
          value: { getData: (type: string) => (type === 'text/html' ? html : ''), files: [] },
        });
        mounted.find('[contenteditable]')?.dispatchEvent(event);
      });
      await act(async () => {
        mounted
          .find('[contenteditable]')
          ?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
          );
      });
      expect(onSave).toHaveBeenCalledExactlyOnceWith(expected);
      expect(mounted.all('[contenteditable] [style],[contenteditable] img')).toHaveLength(0);
    } finally {
      await mounted.unmount();
    }
  },
);

it('refuses an oversized paste without cutting or replacing the current document', async () => {
  const onSave = vi.fn(async () => {});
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
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        value: {
          getData: (type: string) => (type === 'text/plain' ? 'x'.repeat(50_001) : ''),
          files: [],
        },
      });
      mounted.find('[contenteditable]')?.dispatchEvent(event);
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Original');
    expect(mounted.find('.field__error')?.textContent).toContain('50000');
    expect(onSave).not.toHaveBeenCalled();
  } finally {
    await mounted.unmount();
  }
});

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

it.each([
  ['Bold', '**Words**'],
  ['Italic', '*Words*'],
  ['Underline', '++Words++'],
  ['Quote', '> Words'],
  ['Bulleted list', '- Words'],
  ['Numbered list', '1. Words'],
])('applies %s to the selected text and saves its canonical Markdown', async (label, expected) => {
  const onSave = vi.fn(async () => {});
  const mounted = await mount(
    <RichTextEditor value="Words" surface="description" ariaLabel="Description" onSave={onSave} />,
  );
  try {
    await act(async () => {
      editorOf(mounted).commands.selectAll();
    });
    await mounted.click(`button[aria-label="${label}"]`);
    expect(mounted.find(`button[aria-label="${label}"]`)?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    await act(async () => {
      mounted
        .find('[contenteditable]')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
        );
    });
    expect(onSave).toHaveBeenCalledExactlyOnceWith(expected);
  } finally {
    await mounted.unmount();
  }
});

it('the heading picker changes block style, announces its current option and keeps the page h1 free', async () => {
  const onSave = vi.fn(async () => {});
  const mounted = await mount(
    <RichTextEditor value="Words" surface="description" ariaLabel="Description" onSave={onSave} />,
  );
  try {
    await mounted.click('button[aria-label="Text style"]');
    expect(mounted.all('[role="option"]').map((el) => el.textContent)).toEqual([
      'Normal text',
      'Heading 1',
      'Heading 2',
      'Heading 3',
    ]);
    await mounted.click('[role="option"]:nth-child(3)');
    expect(mounted.find('button[aria-label="Text style"]')?.textContent).toBe('H2');
    expect(mounted.all('[contenteditable] h1')).toHaveLength(0);
    expect(mounted.find('[contenteditable] h3')?.textContent).toBe('Words');
    await act(async () => {
      mounted
        .find('[contenteditable]')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }),
        );
    });
    expect(onSave).toHaveBeenCalledExactlyOnceWith('## Words');
  } finally {
    await mounted.unmount();
  }
});

it('the inline link field refuses unsafe addresses without losing the selected text', async () => {
  const onSave = vi.fn(async () => {});
  const mounted = await mount(
    <RichTextEditor value="Words" surface="description" ariaLabel="Description" onSave={onSave} />,
  );
  try {
    await act(async () => {
      editorOf(mounted).commands.selectAll();
    });
    await mounted.click('button[aria-label="Link"]');
    for (const address of [
      'javascript:alert(1)',
      'data:text/html,x',
      'http://example.com',
      '//example.com',
    ]) {
      await mounted.type('input[aria-label="Link address"]', address);
      await act(async () => {
        mounted
          .find('input')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(mounted.find('input')?.getAttribute('aria-invalid')).toBe('true');
      expect(mounted.all('[contenteditable] a')).toHaveLength(0);
    }
    await mounted.type('input[aria-label="Link address"]', 'https://example.com');
    await act(async () => {
      mounted
        .find('input')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(mounted.find('[contenteditable] a')?.getAttribute('href')).toBe('https://example.com');
  } finally {
    await mounted.unmount();
  }
});

it('failed saves keep the typing, and a duplicate save trigger cannot send again in flight', async () => {
  const { promise, reject } = deferredSave();
  const onSave = vi.fn(() => promise);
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
      editorOf(mounted).commands.insertContent('Changed');
    });
    await act(async () => {
      mounted
        .find('[contenteditable]')
        ?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    await act(async () => {
      mounted
        .find('[contenteditable]')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
        );
    });
    expect(onSave).toHaveBeenCalledExactlyOnceWith('Changed');
    await act(async () => {
      reject(new Error('The saved version changed.'));
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Changed');
    expect(mounted.find('.field__error')?.textContent).toBe('The saved version changed.');
  } finally {
    await mounted.unmount();
  }
});

it('a late save never overwrites a newer server value or a draft typed since that value arrived', async () => {
  const { promise, resolve } = deferredSave();
  const onSave = vi.fn(() => promise);
  const props = {
    value: 'Original',
    surface: 'description' as const,
    ariaLabel: 'Description',
    onSave,
  };
  const mounted = await mount(<RichTextEditor {...props} />);
  try {
    await act(async () => {
      editorOf(mounted).commands.selectAll();
      editorOf(mounted).commands.insertContent('Sent');
    });
    await act(async () => {
      mounted
        .find('[contenteditable]')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
        );
    });
    await mounted.render(<RichTextEditor {...props} value="Newer server value" />);
    await act(async () => {
      editorOf(mounted).commands.selectAll();
      editorOf(mounted).commands.insertContent('Newest draft');
      resolve();
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Newest draft');
    await act(async () => {
      mounted
        .find('[contenteditable]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Newer server value');
  } finally {
    await mounted.unmount();
  }
});

it('unmounting while a save is pending safely ignores its late rejection', async () => {
  const { promise, reject } = deferredSave();
  const onSave = vi.fn(() => promise);
  const mounted = await mount(
    <RichTextEditor
      value="Original"
      surface="description"
      ariaLabel="Description"
      onSave={onSave}
    />,
  );
  await act(async () => {
    editorOf(mounted).commands.insertContent('New');
  });
  await act(async () => {
    mounted
      .find('[contenteditable]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  });
  expect(onSave).toHaveBeenCalledOnce();
  await mounted.unmount();
  await act(async () => {
    reject(new Error('Late refusal'));
  });
});

it('a newer server value replaces a pending submitted snapshot when there is no newer typing', async () => {
  const { promise, resolve } = deferredSave();
  const onSave = vi.fn(() => promise);
  const props = {
    value: 'Original',
    surface: 'description' as const,
    ariaLabel: 'Description',
    onSave,
  };
  const mounted = await mount(<RichTextEditor {...props} />);
  try {
    await act(async () => {
      editorOf(mounted).commands.selectAll();
      editorOf(mounted).commands.insertContent('Sent');
    });
    await act(async () => {
      mounted
        .find('[contenteditable]')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
        );
    });
    await mounted.render(<RichTextEditor {...props} value="Newer server value" />);
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Newer server value');
    await act(async () => {
      resolve();
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Newer server value');
  } finally {
    await mounted.unmount();
  }
});

it('keyboard mark shortcuts and undo/redo work while inline code creation stays off', async () => {
  const onSave = vi.fn(async () => {});
  const mounted = await mount(
    <RichTextEditor value="Words" surface="description" ariaLabel="Description" onSave={onSave} />,
  );
  try {
    await act(async () => {
      editorOf(mounted).commands.selectAll();
    });
    for (const key of ['b', 'i', 'u']) {
      await act(async () => {
        mounted
          .find('[contenteditable]')
          ?.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true }));
      });
    }
    expect(mounted.all('[contenteditable] strong em u,[contenteditable] strong u em')).toHaveLength(
      1,
    );
    await act(async () => {
      mounted
        .find('[contenteditable]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true }));
    });
    expect(mounted.all('[contenteditable] code')).toHaveLength(0);
    await act(async () => {
      editorOf(mounted).commands.selectAll();
      editorOf(mounted).commands.insertContent('New');
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('New');
    await act(async () => {
      editorOf(mounted).commands.undo();
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Words');
    await act(async () => {
      editorOf(mounted).commands.redo();
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('New');
  } finally {
    await mounted.unmount();
  }
});

const list = (depth: number): object => ({
  type: 'bulletList',
  content: [
    {
      type: 'listItem',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Level' }] },
        ...(depth > 1 ? [list(depth - 1)] : []),
      ],
    },
  ],
});

it('refuses a fourth list level without changing or cutting the document', async () => {
  const onSave = vi.fn(async () => {});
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
      editorOf(mounted).commands.insertContent(list(4));
    });
    expect(mounted.find('[contenteditable]')?.textContent).toBe('Original');
    expect(mounted.find('.field__error')?.textContent).toContain('three levels');
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => {
      editorOf(mounted).commands.selectAll();
      editorOf(mounted).commands.insertContent(list(3));
    });
    expect(mounted.all('[contenteditable] ul')).toHaveLength(3);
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
