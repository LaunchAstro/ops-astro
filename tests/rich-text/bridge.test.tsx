// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { canonicaliseRichText, toPlainText } from '../../packages/core-wire/src/index.ts';
import {
  parseEditorMarkdown,
  serialiseEditorMarkdown,
} from '../../packages/ui/src/rich-text/bridge.ts';
import { RichTextEditor } from '../../packages/ui/src/rich-text/RichTextEditor.tsx';
import { mount } from '../surfaces/mount.tsx';
import { editorOf } from './editor-control.tsx';

it('keeps a heading in its list item through formatting, save and reopen', async () => {
  const mounted = await mount(
    <RichTextEditor
      value="- Item"
      surface="description"
      ariaLabel="Description"
      onSave={() => Promise.resolve()}
    />,
  );
  try {
    await mounted.click('button[aria-label="Text style"]');
    await mounted.click('[role="option"]:nth-child(3)');
    const editor = editorOf(mounted);
    const saved = serialiseEditorMarkdown(editor.state.doc, 'description');
    expect(saved).toEqual({ ok: true, markdown: '- ## Item' });
    expect(mounted.all('[contenteditable] li h3')).toHaveLength(1);
    expect(mounted.all('[contenteditable] li > p')).toHaveLength(0);
    if (!saved.ok) throw new Error(saved.reason);
    expect(parseEditorMarkdown(editor.state.schema, saved.markdown).eq(editor.state.doc)).toBe(
      true,
    );
  } finally {
    await mounted.unmount();
  }
});

it('preserves a typed trailing hash when saving and reopening a heading', async () => {
  const mounted = await mount(
    <RichTextEditor
      value=""
      surface="description"
      ariaLabel="Description"
      onSave={() => Promise.resolve()}
    />,
  );
  try {
    const schema = editorOf(mounted).state.schema;
    const doc = schema.node('doc', null, [
      schema.node('heading', { level: 2 }, [schema.text('Issue #')]),
    ]);
    const saved = serialiseEditorMarkdown(doc, 'description');
    expect(saved).toEqual({ ok: true, markdown: '## Issue \\#' });
    if (!saved.ok) throw new Error(saved.reason);
    expect(parseEditorMarkdown(schema, saved.markdown).textContent).toBe('Issue #');
  } finally {
    await mounted.unmount();
  }
});

// eslint-disable-next-line max-lines-per-function -- one generated corpus uses one mounted editor schema.
it('round trips generated v1 documents through the real Tiptap schema without changing canonical Markdown', async () => {
  const mounted = await mount(
    <RichTextEditor
      value=""
      surface="description"
      ariaLabel="Description"
      onSave={async () => {}}
    />,
  );
  try {
    const schema = editorOf(mounted).state.schema;
    const inlines = [
      'Plain',
      '**bold**',
      '*italic*',
      '++underlined++',
      '**bold *italic* ++underlined++**',
      '`code ++ ++`',
      'a++b++c',
      '\\# \\| \\+ \\! \\[',
      '[Link](https://example.com/a?q=x&b=y)',
      '[Internal](/b/other/tasks/1)',
      'one\ntwo',
      '<script>literal</script>',
      '![picture](https://example.com/x)',
      '| table |',
      '```js\nconst x = 1\n```',
      'Issue \\#',
      '## Issue \\#',
      '\\+ literal',
      'two \\\\#',
      'C# end',
    ];
    let checked = 0;
    for (const [index, text] of inlines.entries()) {
      for (const wrap of [
        (x: string) => x,
        (x: string) => `# Heading\n\n${x}`,
        (x: string) => `> ${x.replaceAll('\n', '\n> ')}`,
        (x: string) => `- ${x.replaceAll('\n', '\n  ')}\n  - Nested\n    - Deep`,
        (x: string) => `3. ${x.replaceAll('\n', '\n   ')}\n4. Next`,
      ]) {
        const source = wrap(text);
        const canonical = canonicaliseRichText(source, 'description');
        expect(canonical.ok, `generated ${index}: ${source}`).toBe(true);
        if (!canonical.ok) continue;
        const doc = parseEditorMarkdown(schema, canonical.markdown);
        const output = serialiseEditorMarkdown(doc, 'description');
        expect(output, source).toEqual(canonical);
        expect(doc.textContent.replaceAll('\n', ''), source).toContain(
          toPlainText(canonical.markdown).split('\n').find(Boolean) ?? '',
        );
        checked++;
      }
    }
    expect(checked).toBe(100);
  } finally {
    await mounted.unmount();
  }
});
