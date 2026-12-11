// SPDX-License-Identifier: AGPL-3.0-only
import { createElement, Fragment, type ReactElement, type ReactNode } from 'react';
import type Token from 'markdown-it/lib/token.mjs';
import { allowedHref, isInProductLink, parseRichText } from '../../../core-wire/src/index.ts';

export interface RichTextViewProps {
  readonly source: string;
  readonly audience: 'team' | 'client';
  readonly empty?: ReactNode;
}

const TAGS: Readonly<Record<string, string>> = {
  paragraph_open: 'p',
  blockquote_open: 'blockquote',
  bullet_list_open: 'ul',
  ordered_list_open: 'ol',
  list_item_open: 'li',
  strong_open: 'strong',
  em_open: 'em',
  underline_open: 'u',
};

// eslint-disable-next-line max-lines-per-function -- the explicit token allow list is audited together.
function elements(tokens: readonly Token[], audience: 'team' | 'client'): ReactNode[] {
  const root: ReactNode[] = [];
  const stack: { token: Token; children: ReactNode[] }[] = [];
  const children = (): ReactNode[] => stack.at(-1)?.children ?? root;
  for (const [key, token] of tokens.entries()) {
    if (token.nesting === 1) {
      stack.push({ token, children: [] });
    } else if (token.nesting === -1) {
      const frame = stack.pop();
      if (frame === undefined) continue;
      const open = frame.token;
      const content = frame.children;
      let element: ReactNode;
      if (open.type === 'link_open') {
        const href = open.attrGet('href') ?? '';
        const internal = isInProductLink(href);
        element = allowedHref(href, audience) ? (
          <a
            key={key}
            href={href}
            {...(internal ? {} : { target: '_blank', rel: 'noopener noreferrer nofollow' })}
          >
            {content}
          </a>
        ) : (
          <Fragment key={key}>{content}</Fragment>
        );
      } else {
        const tag =
          open.type === 'heading_open'
            ? `h${Math.min(4, Math.max(2, Number(open.tag.slice(1)) + 1))}`
            : TAGS[open.type];
        element =
          tag === undefined || open.hidden ? (
            <Fragment key={key}>{content}</Fragment>
          ) : (
            createElement(
              tag,
              {
                key,
                ...(open.type === 'ordered_list_open' && open.attrGet('start') !== null
                  ? { start: Number(open.attrGet('start')) }
                  : {}),
              },
              content,
            )
          );
      }
      children().push(element);
    } else if (token.type === 'inline') {
      children().push(...elements(token.children ?? [], audience));
    } else if (token.type === 'softbreak' || token.type === 'hardbreak') {
      children().push(<br key={key} />);
    } else if (token.type === 'code_inline') {
      children().push(<code key={key}>{token.content}</code>);
    } else {
      children().push(token.content);
    }
  }
  return root;
}

export function RichTextView({ source, audience, empty }: RichTextViewProps): ReactElement {
  let content: ReactNode = empty;
  if (source.trim() !== '') {
    try {
      content = source.length > 200_000 ? source : elements(parseRichText(source), audience);
    } catch {
      content = source;
    }
  }
  return <div className="md tt__prose rich-text-view">{content}</div>;
}
