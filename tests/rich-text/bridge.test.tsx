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
    expect(checked).toBe(75);
  } finally {
    await mounted.unmount();
  }
});
