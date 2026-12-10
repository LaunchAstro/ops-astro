// SPDX-License-Identifier: AGPL-3.0-only
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
export const richTextMarkdown: MarkdownIt = new MarkdownIt();
export function parseRichText(markdown: string): Token[] {
  return richTextMarkdown.parse(markdown, {});
}
