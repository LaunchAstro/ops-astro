// SPDX-License-Identifier: AGPL-3.0-only
//
// The dock's count chips at load, each read in the frame's own load and kept
// live on the `board` topic of the tab's one stream (C4), as `/inbox/` is.
//
// MP-7-3: the Notifications tab carries INB-1's owed figure from `inbox.count`.
// C71 (CS-7.42): the Team tab carries the reader's unread from
// `chat.conversations`, the sum of each conversation's own count; the server
// signals the board to a conversation's members when a message is written,
// and the Team screen nudges it after the reader's own read or send.
//
// A figure is the read's, never a tally of rows drawn elsewhere; a refused or
// failed read is no figure, never a zero.

import { useEffect, useState } from 'react';
import type {
  ChatConversationsResult,
  InboxCountResult,
} from '../../../../packages/core-wire/src/index.ts';
import { isRefusal, type OperationsClient } from '../operations/client.ts';
import type { Session } from '../session/token.ts';
import { BOARD } from './board-live.ts';
import { hubOf } from './live.ts';

/** A refusal: this reader holds no key for the figure, so it is not asked again this session (#2579). */
const REFUSED = 'refused';
type ReadFigure = (client: OperationsClient) => Promise<number | null | typeof REFUSED>;

const owedOf: ReadFigure = async (client) => {
  const answer = await client.read<InboxCountResult>('inbox.count', {});
  if (isRefusal(answer)) return REFUSED;
  return 'value' in answer ? answer.value.owed : null;
};

const unreadOf: ReadFigure = async (client) => {
  const answer = await client.read<ChatConversationsResult>('chat.conversations', {});
  if (isRefusal(answer)) return REFUSED;
  if (!('value' in answer)) return null;
  // A group the reader has left keeps no marker for them, so its unread could never clear.
  const joined = answer.value.conversations.filter((each) => each.members.length > 0);
  return joined.reduce((sum, each) => sum + each.unread, 0);
};

/** Each client's figures being shown, by the read that refreshes them. */
const shownBy = new WeakMap<OperationsClient, Map<() => void, ReadFigure>>();

/** Each client's refused figures, by the session they were refused for: not asked again for it. */
const refusedBy = new WeakMap<OperationsClient, Map<ReadFigure, Session>>();

/** Re-read the Team tab's figure now: the reader moved their own marker or sent. */
export function nudgeTeamUnread(client: OperationsClient): void {
  for (const [read, figure] of shownBy.get(client) ?? []) if (figure === unreadOf) read();
}

function useBoardFigure(
  client: OperationsClient,
  session: Session | null,
  shown: boolean,
  readFigure: ReadFigure,
): number | null {
  const [figure, setFigure] = useState<{ readonly of: Session; readonly n: number } | null>(null);
  useEffect(() => {
    if (session === null || !shown) return;
    let current = true;
    // Reads overlap; an answer older than the one drawn is dropped, any newer one lands.
    let asked = 0;
    let drawn = 0;
    const refused = refusedBy.get(client) ?? new Map<ReadFigure, Session>();
    refusedBy.set(client, refused);
    const read = (): void => {
      if (refused.get(readFigure) === session) return;
      const ask = ++asked;
      // An answer the figure cannot take (a malformed body) is no figure.
      void readFigure(client)
        .catch(() => null)
        .then((n) => {
          // A refusal holds however late it answers: it outranks any figure drawn.
          if (n === REFUSED) {
            refused.set(readFigure, session);
            if (current) stop();
          }
          if (!current || (ask < drawn && n !== REFUSED)) return n;
          drawn = ask;
          setFigure(n === null || n === REFUSED ? null : { of: session, n });
          return n;
        });
    };
    if (refused.get(readFigure) === session) return;
    read();
    const figures = shownBy.get(client) ?? new Map<() => void, ReadFigure>();
    shownBy.set(client, figures.set(read, readFigure));
    const stop = hubOf(client).follow(BOARD, read);
    return () => {
      current = false;
      figures.delete(read);
      stop();
    };
  }, [client, session, shown, readFigure]);
  return figure !== null && figure.of === session ? figure.n : null;
}

/** The owed figure for this session, or null while unread, refused or failed. */
export const useOwedCount = (
  client: OperationsClient,
  session: Session | null,
  shown: boolean,
): number | null => useBoardFigure(client, session, shown, owedOf);

/** The Team tab's unread for this session, or null while unread, refused or failed. */
export const useTeamUnread = (
  client: OperationsClient,
  session: Session | null,
  shown: boolean,
): number | null => useBoardFigure(client, session, shown, unreadOf);
