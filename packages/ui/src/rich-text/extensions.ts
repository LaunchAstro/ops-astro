// SPDX-License-Identifier: AGPL-3.0-only
import { Extension, type Extensions, type Node as TiptapNode } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';
import { Plugin } from '@tiptap/pm/state';
import type { Node } from '@tiptap/pm/model';
import { allowedHref } from '../../../core-wire/src/index.ts';

function depthAllowed(node: Node, depth = 0): boolean {
  const next =
    depth + (node.type.name === 'bulletList' || node.type.name === 'orderedList' ? 1 : 0);
  if (next > 3) return false;
  let allowed = true;
  node.forEach((child) => {
    if (!depthAllowed(child, next)) allowed = false;
  });
  return allowed;
}

const kit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (extension.name === 'listItem')
        return (extension as TiptapNode).extend({ content: 'block+' });
      if (extension.name === 'code')
        return extension.extend({
          addInputRules: () => [],
          addPasteRules: () => [],
          addKeyboardShortcuts: () => ({}),
        });
      if (extension.name === 'heading')
        return (extension as TiptapNode).extend({
          renderHTML({ node, HTMLAttributes }) {
            const level = Number(node.attrs['level']);
            return [`h${level + 1}`, { ...HTMLAttributes, 'data-rich-text-level': level }, 0];
          },
        });
      return extension;
    });
  },
}).configure({
  heading: { levels: [1, 2, 3] },
  codeBlock: false,
  horizontalRule: false,
  strike: false,
  trailingNode: false,
  link: {
    autolink: false,
    linkOnPaste: false,
    openOnClick: false,
    isAllowedUri: (url) => allowedHref(url, 'team'),
    shouldAutoLink: (url) => allowedHref(url, 'team'),
  },
});

export function richTextExtensions(
  placeholder = '',
  onRefusal?: (reason: string) => void,
): Extensions {
  return [
    kit,
    Placeholder.configure({ placeholder }),
    Extension.create({
      name: 'richTextDepth',
      addProseMirrorPlugins() {
        return [
          new Plugin({
            filterTransaction(transaction) {
              if (!transaction.docChanged || depthAllowed(transaction.doc)) return true;
              onRefusal?.('Lists can nest up to three levels.');
              return false;
            },
          }),
        ];
      },
    }),
  ];
}
