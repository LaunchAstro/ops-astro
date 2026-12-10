// SPDX-License-Identifier: AGPL-3.0-only
import type Token from 'markdown-it/lib/token.mjs';
import {
  RICH_TEXT_ALLOWED_TOKENS,
  RICH_TEXT_LIMITS,
  RICH_TEXT_MAX_INPUT,
  RICH_TEXT_MAX_LINKS,
  RICH_TEXT_MAX_LIST_DEPTH,
  type RichTextSurface,
} from './format.ts';
import { allowedHref } from './href.ts';
import { parseRichText, type RichTextParseEnvironment } from './parse.ts';

export type CanonicalRichText = { ok: true; markdown: string } | { ok: false; reason: string };
interface Block {
  token: Token;
  children: Block[];
}

function escapeText(text: string): string {
  return text
    .replaceAll(/[\\`*_[\]<>+|]/gu, '\\$&')
    .replaceAll(/&(?=#(?:x[0-9a-f]+|\d+);|[a-z][a-z0-9]+;)/giu, '\\&')
    .replaceAll(/^(\s*)(#{1,}|[-=~]+)(?=\s|$)/gmu, '$1\\$2')
    .replaceAll(/^(\s*\d+)([.)])(?=\s|$)/gmu, '$1\\$2');
}

function codeSpan(content: string): string {
  const runs = content.match(/`+/gu) ?? [];
  const delimiter = '`'.repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
  const pad =
    content.startsWith('`') ||
    content.endsWith('`') ||
    (content.startsWith(' ') && content.endsWith(' ') && /\S/u.test(content));
  return `${delimiter}${pad ? ' ' : ''}${content}${pad ? ' ' : ''}${delimiter}`;
}

function inlineMarkdown(tokens: Token[]): string {
  let output = '';
  const links: string[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
        output += escapeText(token.content);
        break;
      case 'code_inline':
        output += codeSpan(token.content);
        break;
      case 'softbreak':
      case 'hardbreak':
        output += '\n';
        break;
      case 'strong_open':
      case 'strong_close':
        output += '**';
        break;
      case 'em_open':
      case 'em_close':
        output += '*';
        break;
      case 'underline_open':
      case 'underline_close':
        output += '++';
        break;
      case 'link_open':
        output += '[';
        links.push(token.attrGet('href') ?? '');
        break;
      case 'link_close':
        output += `](${(links.pop() ?? '').replaceAll(/[\\()[\]]/gu, '\\$&').replaceAll('&', '&amp;')})`;
        break;
    }
  }
  return output;
}

function blockTree(tokens: Token[]): Block[] {
  const roots: Block[] = [];
  const stack: Block[][] = [roots];
  for (const token of tokens) {
    if (token.nesting === -1) {
      stack.pop();
      continue;
    }
    const block: Block = { token, children: [] };
    stack.at(-1)?.push(block);
    if (token.nesting === 1) stack.push(block.children);
  }
  return roots;
}

function blockMarkdown(block: Block): string {
  const { token, children } = block;
  const content = (): string => children.map((child) => blockMarkdown(child)).join('\n\n');
  switch (token.type) {
    case 'inline':
      return inlineMarkdown(token.children ?? []);
    case 'paragraph_open':
      return content();
    case 'heading_open':
      return `${'#'.repeat(Number(token.tag.slice(1)))} ${content()}`;
    case 'blockquote_open':
      return content()
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    case 'bullet_list_open':
    case 'ordered_list_open': {
      const ordered = token.type === 'ordered_list_open';
      const start = Number(token.attrGet('start') ?? 1);
      const loose = children.some((item) =>
        item.children.some((child) => child.token.type === 'paragraph_open' && !child.token.hidden),
      );
      return children
        .map((item, index) => {
          const marker = ordered ? `${start + index}. ` : '- ';
          const value = item.children
            .map((child, i) => {
              const nestedList =
                child.token.type === 'bullet_list_open' || child.token.type === 'ordered_list_open';
              return `${i ? (nestedList ? '\n' : '\n\n') : ''}${blockMarkdown(child)}`;
            })
            .join('');
          return value
            .split('\n')
            .map((line, i) => `${i ? ' '.repeat(marker.length) : marker}${line}`)
            .join('\n');
        })
        .join(loose ? '\n\n' : '\n');
    }
    default:
      return content();
  }
}

export function serialiseRichTextTokens(tokens: Token[]): string {
  return blockTree(tokens)
    .map((block) => blockMarkdown(block))
    .join('\n\n');
}

function tokenRefusal(tokens: Token[]): string | undefined {
  let links = 0;
  let depth = 0;
  const visit = (items: Token[]): string | undefined => {
    for (const token of items) {
      if (!RICH_TEXT_ALLOWED_TOKENS.has(token.type)) return 'Unsupported rich text token';
      if (token.type === 'heading_open' && !/^h[1-3]$/u.test(token.tag))
        return 'Heading level exceeds 3';
      if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
        depth += 1;
        if (depth > RICH_TEXT_MAX_LIST_DEPTH) return 'List depth exceeds 3';
      }
      if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') depth -= 1;
      if (token.type === 'link_open') {
        links += 1;
        if (links > RICH_TEXT_MAX_LINKS) return 'Link count exceeds 1000';
        if (!allowedHref(token.attrGet('href') ?? '')) return 'Link address is not allowed';
      }
      if (token.children) {
        const refusal = visit(token.children);
        if (refusal) return refusal;
      }
    }
    return undefined;
  };
  return visit(tokens);
}

export function canonicaliseRichText(text: string, surface: RichTextSurface): CanonicalRichText {
  if (text.length >= RICH_TEXT_MAX_INPUT)
    return { ok: false, reason: 'Input exceeds the parsing limit' };
  const limit = RICH_TEXT_LIMITS[surface];
  if (text.length > limit) return { ok: false, reason: `Text exceeds ${limit} characters` };
  if (text.includes('\u0000') || /[\uD800-\uDFFF]/u.test(text)) {
    return { ok: false, reason: 'Text contains NUL or an unpaired Unicode surrogate' };
  }
  const environment: RichTextParseEnvironment = {};
  const tokens = parseRichText(text, environment);
  if (environment.excessiveNesting)
    return { ok: false, reason: 'Markup nesting exceeds the parsing limit' };
  if (
    environment.invalidHref ||
    Object.values(environment.references ?? {}).some((ref) => !allowedHref(ref.href))
  ) {
    return { ok: false, reason: 'Link address is not allowed' };
  }
  const reason = tokenRefusal(tokens);
  if (reason) return { ok: false, reason };
  const markdown = serialiseRichTextTokens(tokens);
  if (markdown.length > limit)
    return { ok: false, reason: `Canonical text exceeds ${limit} characters` };
  return { ok: true, markdown };
}
