// SPDX-License-Identifier: AGPL-3.0-only
// Read-only impact report for the shared rich text renderer.
// Run with Node 24: node scripts/ops/rich-text-impact-report.mjs
// Set RICH_TEXT_REPORT_DATABASE_URL explicitly to a connection allowed to read
// every business. READ ONLY prevents writes; row_security=off refuses a partial
// RLS-filtered report. No .env file, fallback credential or migration is used.
// Counts cover every stored task description, including trashed tasks, and
// current Docs bodies, not version history. Output contains business IDs and
// counts only. No task/page IDs are selected. A failed scan prints no counts.

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createElement as h, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import postgres from 'postgres';
import { parseRichText } from '../../packages/core-wire/src/rich-text/parse.ts';
import { allowedHref } from '../../packages/core-wire/src/rich-text/href.ts';
import { isInProductLink } from '../../packages/core-wire/src/page-link.ts';

// Frozen legacy parsing from apps/web/src/screens/task/Markdown.tsx at
// commit 5a1f68cb087411440709f27ef061d1501c5e8893. JSX is expressed as
// createElement so Node needs no JSX loader.
function legacyBlocks(source) {
  const blocks = [];
  let paragraph = [];
  const close = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', lines: paragraph });
    paragraph = [];
  };
  for (const line of source.split('\n')) {
    const heading = /^\s*#{1,4}\s+(.*)$/u.exec(line);
    const bullet = /^\s*[-*+]\s+(.*)$/u.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/u.exec(line);
    if (line.trim() === '') close();
    else if (heading !== null) {
      close();
      blocks.push({ kind: 'heading', text: heading[1] ?? '' });
    } else if (bullet !== null || numbered !== null) {
      close();
      const ordered = numbered !== null;
      const item = (bullet ?? numbered)?.[1] ?? '';
      const last = blocks.at(-1);
      if (last?.kind === 'list' && last.ordered === ordered)
        blocks[blocks.length - 1] = { ...last, items: [...last.items, item] };
      else blocks.push({ kind: 'list', ordered, items: [item] });
    } else paragraph.push(line);
  }
  close();
  return blocks;
}

function legacyInline(text) {
  const out = [];
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\([^)]*\)/gu;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    if (start > at) out.push(text.slice(at, start));
    const [, bold, code, words] = match;
    if (bold === undefined && code === undefined) out.push(words);
    else if (code === undefined) out.push(h('strong', { key: start }, bold));
    else out.push(h('code', { key: start }, code));
    at = start + match[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function legacyElements(source) {
  return legacyBlocks(source).map((block, index) => {
    if (block.kind === 'heading')
      return h(
        'p',
        { key: index, className: 'md__h' },
        h('strong', null, legacyInline(block.text)),
      );
    if (block.kind === 'list')
      return h(
        block.ordered ? 'ol' : 'ul',
        { key: index },
        block.items.map((item, at) => h('li', { key: at }, legacyInline(item))),
      );
    return h(
      'p',
      { key: index },
      block.lines.flatMap((line, at) =>
        at === 0 ? legacyInline(line) : [h('br', { key: `br-${at}` }), ...legacyInline(line)],
      ),
    );
  });
}

// The node/attribute rules of RichTextView, with the presentation wrapper
// omitted. Tests compare this body against the actual shared React component.
const TAGS = {
  paragraph_open: 'p',
  blockquote_open: 'blockquote',
  bullet_list_open: 'ul',
  ordered_list_open: 'ol',
  list_item_open: 'li',
  strong_open: 'strong',
  em_open: 'em',
  underline_open: 'u',
};
function sharedElement(frame, key) {
  const open = frame.token;
  let element;
  if (open.type === 'link_open') {
    const href = open.attrGet('href') ?? '';
    element = allowedHref(href, 'team')
      ? h(
          'a',
          {
            key,
            href,
            ...(isInProductLink(href)
              ? {}
              : {
                  target: '_blank',
                  rel: 'noopener noreferrer nofollow',
                }),
          },
          frame.children,
        )
      : h(Fragment, { key }, frame.children);
  } else {
    const tag =
      open.type === 'heading_open'
        ? `h${Math.min(4, Math.max(2, Number(open.tag.slice(1)) + 1))}`
        : TAGS[open.type];
    element =
      tag === undefined || open.hidden
        ? h(Fragment, { key }, frame.children)
        : h(
            tag,
            {
              key,
              ...(open.type === 'ordered_list_open' && open.attrGet('start') !== null
                ? { start: Number(open.attrGet('start')) }
                : {}),
            },
            frame.children,
          );
  }
  return element;
}

function sharedElements(tokens) {
  const root = [];
  const stack = [];
  const children = () => stack.at(-1)?.children ?? root;
  for (const [key, token] of tokens.entries()) {
    if (token.nesting === 1) stack.push({ token, children: [] });
    else if (token.nesting === -1) {
      const frame = stack.pop();
      if (frame === undefined) continue;
      const element = sharedElement(frame, key);
      children().push(element);
    } else if (token.type === 'inline') children().push(...sharedElements(token.children ?? []));
    else if (token.type === 'softbreak' || token.type === 'hardbreak')
      children().push(h('br', { key }));
    else if (token.type === 'code_inline') children().push(h('code', { key }, token.content));
    else children().push(token.content);
  }
  return root;
}

/** Compare rendered bodies, not canonical Markdown spelling or wrapper CSS. */
export function renderedBody(source, renderer) {
  let content;
  if (renderer === 'legacy') content = legacyElements(source);
  else if (source.trim() === '') content = null;
  else {
    try {
      content = source.length > 200_000 ? source : sharedElements(parseRichText(source));
    } catch {
      content = source;
    }
  }
  return renderToStaticMarkup(h(Fragment, null, content));
}

const SOURCES = `
  select business_id, 'business' as surface, '' as source from public.businesses
  union all
  select r.business_id, 'description', coalesce(r.data ->> 'description', '')
    from public.records r
    join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
   where t.key = 'task'
  union all
  select business_id, 'docs_page', body from public.docs_pages`;

/** Each source is discarded after comparison; only business IDs and counts survive. */
export function impactReport(sql) {
  return sql.begin('isolation level repeatable read read only', async (transaction) => {
    const [mode] = await transaction.unsafe(
      "select current_setting('transaction_read_only') as read_only",
    );
    if (mode?.read_only !== 'on') throw new Error('read-only transaction required');
    await transaction.unsafe('set local row_security = off');
    const businesses = new Map();
    for await (const rows of transaction.unsafe(SOURCES).cursor(100)) {
      for (const { business_id: businessId, surface, source } of rows) {
        let counts = businesses.get(businessId);
        if (counts === undefined) {
          counts = {
            businessId,
            descriptions: { total: 0, changed: 0 },
            docsPages: { total: 0, changed: 0 },
          };
          businesses.set(businessId, counts);
        }
        if (surface === 'business') continue;
        const counter = surface === 'description' ? counts.descriptions : counts.docsPages;
        counter.total += 1;
        if (renderedBody(source, 'legacy') !== renderedBody(source, 'shared')) counter.changed += 1;
      }
    }
    return [...businesses.values()].toSorted((a, b) => a.businessId.localeCompare(b.businessId));
  });
}

/** Errors can contain source text and credentials. Never forward their messages. */
export async function runReport({
  environment = process.env,
  connect = postgres,
  output = (line) => console.log(line),
  error = (line) => console.error(line),
} = {}) {
  const url = environment.RICH_TEXT_REPORT_DATABASE_URL;
  if (!url) {
    error('rich-text-impact-report: set RICH_TEXT_REPORT_DATABASE_URL explicitly');
    return 2;
  }
  let sql;
  try {
    sql = connect(url, { max: 1, connect_timeout: 10, onnotice: () => {} });
    const businesses = await impactReport(sql);
    await sql.end({ timeout: 5 });
    output(
      JSON.stringify({ scope: 'all stored tasks and current Docs pages', businesses }, null, 2),
    );
    return 0;
  } catch {
    if (sql !== undefined) {
      try {
        await sql.end({ timeout: 5 });
      } catch {
        /* Do not disclose connection errors. */
      }
    }
    error('rich-text-impact-report: read-only scan failed; no report produced');
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  process.exitCode = await runReport();
