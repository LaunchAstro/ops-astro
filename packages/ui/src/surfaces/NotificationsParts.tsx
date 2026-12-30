// SPDX-License-Identifier: AGPL-3.0-only
//
// Two parts of the Notifications list (`Notifications.tsx`, for its line cap):
// a row's kind mark, and "Mark all as read" (#4055).

import type { ReactElement } from 'react';
import { Icon, type GlyphName } from '../primitives/Icon.tsx';
import { unreadMentions, type InboxItem } from '../state/inbox.ts';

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
