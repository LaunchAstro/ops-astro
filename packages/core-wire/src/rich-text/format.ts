// SPDX-License-Identifier: AGPL-3.0-only
export const RICH_TEXT_FORMAT = 1;
export type RichTextSurface = 'description' | 'docs_page';
export const RICH_TEXT_LIMITS: Readonly<Record<RichTextSurface, number>> = {
  description: 50_000,
  docs_page: 200_000,
};
export const RICH_TEXT_MAX_LINKS = 1_000;
export const RICH_TEXT_MAX_LIST_DEPTH = 3;
export const RICH_TEXT_MAX_INPUT: number = 5 * 1024 * 1024;
export const RICH_TEXT_ALLOWED_TOKENS: ReadonlySet<string> = new Set([
  'paragraph_open',
  'paragraph_close',
  'heading_open',
  'heading_close',
  'blockquote_open',
  'blockquote_close',
  'bullet_list_open',
  'bullet_list_close',
  'ordered_list_open',
  'ordered_list_close',
  'list_item_open',
  'list_item_close',
  'inline',
  'text',
  'softbreak',
  'hardbreak',
  'strong_open',
  'strong_close',
  'em_open',
  'em_close',
  'underline_open',
  'underline_close',
  'link_open',
  'link_close',
  'code_inline',
]);
