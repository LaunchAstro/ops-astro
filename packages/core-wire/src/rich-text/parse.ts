// SPDX-License-Identifier: AGPL-3.0-only
import MarkdownIt from 'markdown-it';
import Token from 'markdown-it/lib/token.mjs';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';
import type { Delimiter } from 'markdown-it/lib/rules_inline/state_inline.mjs';
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs';
import { allowedHref } from './href.ts';

export interface RichTextParseEnvironment {
  invalidHref?: boolean;
  excessiveNesting?: boolean;
  references?: Record<string, { href: string; title: string }>;
}

const parserOptions = { html: false, linkify: false, breaks: true, maxNesting: 32 };
export const richTextMarkdown: MarkdownIt = new MarkdownIt(parserOptions).disable([
  'code',
  'fence',
  'table',
  'image',
  'hr',
  'strikethrough',
]);

// Keep attempted unsafe destinations in tokens so the authority can refuse them.
// Renderers still apply allowedHref before making any anchor.
richTextMarkdown.validateLink = () => true;

function underline(state: StateInline, silent: boolean): boolean {
  if (silent || state.src[state.pos] !== '+') return false;
  const scanned = state.scanDelims(state.pos, true);
  if (scanned.length < 2) return false;
  if (scanned.length % 2) state.push('text', '', 0).content = '+';
  for (let i = scanned.length % 2; i < scanned.length; i += 2) {
    state.push('text', '', 0).content = '++';
    state.delimiters.push({
      marker: 43,
      length: 0,
      token: state.tokens.length - 1,
      end: -1,
      open: scanned.can_open,
      close: scanned.can_close,
    });
  }
  state.pos += scanned.length;
  return true;
}

function underlinePairs(state: StateInline, delimiters: Delimiter[]): void {
  for (const opener of delimiters) {
    if (opener.marker !== 43 || opener.end < 0) continue;
    const closer = delimiters[opener.end];
    if (!closer) continue;
    for (const [index, type, nesting] of [
      [opener.token, 'underline_open', 1],
      [closer.token, 'underline_close', -1],
    ] as const) {
      const token = state.tokens[index];
      if (!token) continue;
      token.type = type;
      token.tag = 'u';
      token.nesting = nesting;
      token.markup = '++';
      token.content = '';
    }
    const lone = state.tokens[closer.token - 1];
    if (lone?.type === 'text' && lone.content === '+') {
      let end = closer.token;
      while (state.tokens[end + 1]?.type === 'underline_close') end += 1;
      state.tokens.splice(closer.token - 1, 1);
      state.tokens.splice(end, 0, lone);
    }
  }
}
richTextMarkdown.inline.ruler.before('emphasis', 'underline', underline);
richTextMarkdown.inline.ruler2.before('emphasis', 'underline', (state) => {
  underlinePairs(state, state.delimiters);
  for (const meta of state.tokens_meta) {
    if (meta) underlinePairs(state, meta.delimiters);
  }
  return true;
});

function destinationEnd(source: string, start: number, end: number): number {
  let depth = 1;
  let quote = '';
  let angle = false;
  for (let i = start; i < end; i += 1) {
    if (source[i] === '\\') {
      i += 1;
      continue;
    }
    if (quote) {
      if (source[i] === quote) quote = '';
      continue;
    }
    if (angle) {
      if (source[i] === '>') angle = false;
      continue;
    }
    if (source[i] === '<' && i === start) {
      angle = true;
      continue;
    }
    if ((source[i] === '"' || source[i] === "'") && /\s/u.test(source[i - 1] ?? '')) {
      quote = source[i] ?? '';
      continue;
    }
    if (source[i] === '(') depth += 1;
    if (source[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

richTextMarkdown.inline.ruler.before('link', 'attempted_link', (state, silent) => {
  if (silent) return false;
  let address: string | undefined;
  if (state.src[state.pos] === '[') {
    const close = state.md.helpers.parseLinkLabel(state, state.pos, true);
    if (close >= 0 && state.src[close + 1] === '(') {
      const end = destinationEnd(state.src, close + 2, state.posMax);
      address = state.src.slice(close + 2, end >= 0 ? end : state.posMax);
      // A title is metadata; whitespace in the destination itself is forbidden.
      address = address.replace(/\s+["'][\s\S]*["']\s*$/u, '');
      if (address.startsWith('<') && address.endsWith('>')) address = address.slice(1, -1);
    }
  } else if (state.src[state.pos] === '<') {
    const end = state.src.indexOf('>', state.pos + 1);
    const content = state.src.slice(state.pos + 1, end);
    if (end >= 0 && /^[^\s<>]+:/u.test(content)) address = content;
  }
  if (address !== undefined && !allowedHref(state.md.utils.unescapeAll(address))) {
    const environment: RichTextParseEnvironment = state.env;
    environment.invalidHref = true;
  }
  return false;
});

richTextMarkdown.inline.ruler.before('link', 'literal_image', (state, silent) => {
  if (state.src.slice(state.pos, state.pos + 2) !== '![') return false;
  const close = state.md.helpers.parseLinkLabel(state, state.pos + 1, false);
  if (close < 0) return false;
  let end = close;
  if (state.src[close + 1] === '(') end = destinationEnd(state.src, close + 2, state.posMax);
  else if (state.src[close + 1] === '[') end = state.src.indexOf(']', close + 2);
  if (end < 0) return false;
  if (!silent) state.push('text', '', 0).content = state.src.slice(state.pos, end + 1);
  state.pos = end + 1;
  return true;
});

function literalBlock(state: StateBlock, start: number, end: number, silent: boolean): boolean {
  const line = (index: number): string =>
    state.src.slice((state.bMarks[index] ?? 0) + (state.tShift[index] ?? 0), state.eMarks[index]);
  const first = line(start);
  const marker = /^(`{3,}|~{3,})/u.exec(first)?.[1];
  const fence =
    marker?.startsWith('`') && first.slice(marker.length).includes('`') ? undefined : marker;
  const indented = (state.sCount[start] ?? 0) - state.blkIndent >= 4;
  const table =
    first.includes('|') &&
    start + 1 < end &&
    /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/u.test(line(start + 1));
  const rule = /^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/u.test(first);
  const deep = state.level >= 30;
  if (!fence && !indented && !table && !rule && !/^#{4,}(?:\s|$)/u.test(first) && !deep)
    return false;
  if (silent) return true;
  let next = start + 1;
  if (deep) {
    const environment: RichTextParseEnvironment = state.env;
    environment.excessiveNesting = true;
    next = end;
  } else if (fence) {
    while (next < end) {
      if (!state.isEmpty(next) && (state.sCount[next] ?? 0) < state.blkIndent) break;
      const closing = line(next).trim();
      next += 1;
      if (closing.length >= fence.length && [...closing].every((char) => char === fence[0])) break;
    }
  } else if (indented) {
    while (next < end && (state.isEmpty(next) || (state.sCount[next] ?? 0) - state.blkIndent >= 4))
      next += 1;
  } else if (table) {
    next += 1;
    while (next < end && line(next).includes('|') && !state.isEmpty(next)) next += 1;
  }
  state.push('paragraph_open', 'p', 1).map = [start, next];
  const token = state.push('literal_inline', '', 0);
  token.content = state
    .getLines(start, next, state.blkIndent + (indented ? 4 : 0), false)
    .replace(/\n$/u, '');
  token.map = [start, next];
  state.push('paragraph_close', 'p', -1);
  state.line = next;
  return true;
}
richTextMarkdown.block.ruler.before('code', 'literal_block', literalBlock, {
  alt: ['paragraph', 'reference', 'blockquote', 'list'],
});
richTextMarkdown.core.ruler.after('inline', 'literal_inline', (state) => {
  for (const token of state.tokens) {
    if (token.type !== 'literal_inline') continue;
    token.type = 'inline';
    token.children = token.content.split('\n').flatMap((line, index) => {
      const text = new Token('text', '', 0);
      text.content = line;
      return index ? [new Token('softbreak', 'br', 0), text] : [text];
    });
  }
});

export function parseRichText(
  markdown: string,
  environment: RichTextParseEnvironment = {},
): Token[] {
  return richTextMarkdown.parse(markdown, environment);
}
