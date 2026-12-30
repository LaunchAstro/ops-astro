// SPDX-License-Identifier: AGPL-3.0-only
//
// Parts of the Notifications list (`Notifications.tsx`, for its line cap): a
// row's kind mark, a group's head, "Mark all as read" (#4055) and the bell.

import type { ReactElement } from 'react';
import { Icon, type GlyphName } from '../primitives/Icon.tsx';
import { unreadMentions, type InboxGroup, type InboxItem } from '../state/inbox.ts';
import { follow, type OpenHow } from './gesture.ts';

// The kind mark (`KIND_MARK`) and its axis: a teammate's in second ink, progress muted, rest faint.
type Mark = readonly [glyph: GlyphName | '@', axis: 'client' | 'team' | 'progress'];
const MARK: Readonly<Record<InboxItem['reason'], Mark>> = {
  decision: ['check', 'client'],
  waiting_run: ['clock', 'client'],
  run_finished: ['check', 'progress'],
  assignment: ['user', 'team'],
  mention: ['@', 'team'],
  incident: ['bolt', 'client'],
  client_comment: ['comment-alt', 'client'],
  delete_request: ['cross-small', 'team'],
  reply: ['comment-alt', 'team'],
};

export function KindMark(props: { readonly reason: InboxItem['reason'] }): ReactElement {
  const [glyph, axis] = MARK[props.reason];
  return (
    <span className={`nt__mark nt__mark--${axis}`} aria-hidden="true">
      {glyph === '@' ? <span className="nt__at">@</span> : <Icon name={glyph} size="sm" />}
    </span>
  );
}

/** A group's name, its client's door where it has one, and how much of it is owed. */
export function GroupHead(props: {
  readonly group: InboxGroup;
  readonly onOpenClient: (key: string, how: OpenHow) => void;
}): ReactElement {
  const { ref, owe } = props.group;
  return (
    <h3 className="nt__ghead">
      {ref.href === undefined ? (
        <span className="nt__gname">{ref.name}</span>
      ) : (
        <a
          className="nt__gname"
          href={ref.href}
          onClick={(event) => {
            follow(event, (how) => {
              props.onOpenClient(ref.key, how);
            });
          }}
        >
          {ref.name}
        </a>
      )}
      {owe === 0 ? null : (
        <span className="cbadge" aria-label={`${String(owe)} owed a response`}>
          {owe}
        </span>
      )}
    </h3>
  );
}

/** Closes every mention and reply drawn at once; what is owed stays. Nothing to close draws nothing. */
export function MarkAllRead({
  items,
  onMarkAllRead,
}: {
  readonly items: readonly InboxItem[];
  readonly onMarkAllRead?: ((itemIds: readonly string[]) => void) | undefined;
}): ReactElement | null {
  const mentions = unreadMentions(items);
  if (onMarkAllRead === undefined || mentions.length === 0) return null;
  return (
    <button
      type="button"
      className="btn btn--ghost btn--sm"
      onClick={() => {
        onMarkAllRead(mentions);
      }}
    >
      Mark all as read
    </button>
  );
}

/** The bell carries `inbox.count` in its first paint; nothing owed draws no badge. */
export function Bell(props: {
  readonly owedCount: number;
  readonly onOpen: () => void;
}): ReactElement {
  const owed = props.owedCount > 0;
  return (
    <button
      type="button"
      className="bell"
      aria-label={
        owed ? `Notifications, ${String(props.owedCount)} owed a response` : 'Notifications'
      }
      onClick={props.onOpen}
    >
      <span className="bell__glyph" aria-hidden="true" />
      {owed ? (
        <span className="cbadge cbadge--corner" aria-hidden="true">
          {props.owedCount}
        </span>
      ) : null}
    </button>
  );
}
