// SPDX-License-Identifier: AGPL-3.0-only
import { parseRichText } from './parse.ts';

export function toPlainText(markdown: string, maxChars?: number): string {
  let text = '';
  let listDepth = 0;
  for (const token of parseRichText(markdown)) {
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') listDepth += 1;
    if (token.type === 'inline') {
      for (const child of token.children ?? []) {
        if (child.type === 'text' || child.type === 'code_inline') text += child.content;
        if (child.type === 'hardbreak' || child.type === 'softbreak') text += '\n';
      }
    }
    if (token.type === 'paragraph_close' || token.type === 'heading_close')
      text += listDepth ? '\n' : '\n\n';
    if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      listDepth -= 1;
      if (listDepth === 0) text = `${text.trimEnd()}\n\n`;
    }
  }
  text = text.trimEnd();
  if (maxChars === undefined) return text;
  const clipped = text.slice(0, Math.max(0, maxChars));
  return /[\uD800-\uDBFF]$/u.test(clipped) ? clipped.slice(0, -1) : clipped;
}
