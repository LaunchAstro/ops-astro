// SPDX-License-Identifier: AGPL-3.0-only
import {
  MarkdownParser,
  MarkdownSerializer,
  defaultMarkdownSerializer,
} from 'prosemirror-markdown';
import type { Node, Schema } from '@tiptap/pm/model';
import {
  canonicaliseRichText,
  richTextMarkdown,
  type RichTextSurface,
} from '../../../core-wire/src/index.ts';

export function parseEditorMarkdown(schema: Schema, source: string): Node {
  const checked = canonicaliseRichText(source, 'docs_page');
  if (!checked.ok) {
    return schema.node('doc', null, [
      schema.node('paragraph', null, source === '' ? [] : [schema.text(source)]),
    ]);
  }
  return new MarkdownParser(schema, richTextMarkdown, {
    paragraph: { block: 'paragraph' },
    blockquote: { block: 'blockquote' },
    heading: { block: 'heading', getAttrs: (token) => ({ level: Number(token.tag.slice(1)) }) },
    bullet_list: { block: 'bulletList' },
    ordered_list: {
      block: 'orderedList',
      getAttrs: (token) => ({ start: Number(token.attrGet('start') ?? 1) }),
    },
    list_item: { block: 'listItem' },
    hardbreak: { node: 'hardBreak' },
    softbreak: { node: 'hardBreak' },
    strong: { mark: 'bold' },
    em: { mark: 'italic' },
    underline: { mark: 'underline' },
    code_inline: { mark: 'code', noCloseToken: true },
    link: { mark: 'link', getAttrs: (token) => ({ href: token.attrGet('href') }) },
  }).parse(checked.markdown);
}

const serializer = new MarkdownSerializer(
  {
    paragraph(state, node) {
      state.renderInline(node);
      state.closeBlock(node);
    },
    heading(state, node) {
      state.write('#'.repeat(Number(node.attrs['level'])) + ' ');
      state.renderInline(node, false);
      state.closeBlock(node);
    },
    blockquote(state, node) {
      state.wrapBlock('> ', null, node, () => state.renderContent(node));
    },
    bulletList(state, node) {
      state.renderList(node, '  ', () => '- ');
    },
    orderedList(state, node) {
      const start = Number(node.attrs['start'] ?? 1);
      const width = String(start + node.childCount - 1).length;
      state.renderList(
        node,
        ' '.repeat(width + 2),
        (index) => String(start + index).padStart(width, ' ') + '. ',
      );
    },
    listItem(state, node) {
      state.renderContent(node);
    },
    hardBreak(state) {
      state.write('\n');
    },
    text: defaultMarkdownSerializer.nodes['text']!,
  },
  {
    bold: { open: '**', close: '**', mixable: true, expelEnclosingWhitespace: true },
    italic: { open: '*', close: '*', mixable: true, expelEnclosingWhitespace: true },
    underline: { open: '++', close: '++', mixable: true, expelEnclosingWhitespace: true },
    link: defaultMarkdownSerializer.marks['link']!,
    code: defaultMarkdownSerializer.marks['code']!,
  },
  { hardBreakNodeName: 'hardBreak', escapeExtraCharacters: /(?<!\\)[+|#]/gu },
);

/** Unsaved host custody must retain typed text even when a later save refuses its size. */
export function serialiseEditorDraft(doc: Node): string {
  return serializer.serialize(doc, { tightLists: true });
}

export function serialiseEditorMarkdown(
  doc: Node,
  surface: RichTextSurface,
): ReturnType<typeof canonicaliseRichText> {
  return canonicaliseRichText(serialiseEditorDraft(doc), surface);
}
