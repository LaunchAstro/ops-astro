// SPDX-License-Identifier: AGPL-3.0-only
//
// The dock's count chips at load, each read in the frame's own load and kept
// live on the `board` topic of the tab's one stream (C4), as `/inbox/` is.
//
// The Notifications tab carries the entries owed and not opened yet, from `inbox.read`'s own
// `counted` and `seenAt`: opening one takes it off the bell while the list keeps it.
// C71 (CS-7.42), #4057: the Team tab carries the reader's open mentions and unread
// from `chat.conversations`, the sum of each conversation's own; the server
// signals the board to a conversation's members when a message is written,
// and the Team screen nudges it after the reader's own read or send.
//
// A figure is the read's, never a tally of rows drawn elsewhere; a refused or
// failed read is no figure, never a zero. A refused read is kept for its owner
// (#2617, `refused-reads.ts`): not asked again, and no figure while it holds,
// however late the refusal lands and whichever face was open.

import { useEffect, useReducer, useState } from 'react';
import type { Waiting } from '@launchastro/ui';
import type {
  ChatConversationsResult,
  InboxReadResult,
} from '../../../../packages/core-wire/src/index.ts';
import {
  isRefusal,
  type CallResult,
  type OperationsClient,
  type ReadName,
} from '../operations/client.ts';
import type { Session } from '../session/token.ts';
import { BOARD } from './board-live.ts';
import { hubOf } from './live.ts';
import { hearRead } from './read-elsewhere.ts';
import { noteRefused, wasRefused } from './refused-reads.ts';

/** A figure's read: its name, and the figure it answers (null for none), the refusal kept. */
interface ReadFigure<T> {
  readonly name: ReadName;
  readonly read: (client: OperationsClient) => Promise<T | null>;
  /** Another tab's read of a conversation moves it too (`read-elsewhere.ts`). */
  readonly hears?: true;
}

const owedOf: ReadFigure<number> = {
  name: 'inbox.read',
  read: async (client) => {
    const answer = await client.read<InboxReadResult>('inbox.read', {});
    if (isRefusal(answer)) noteRefused(client, 'inbox.read');
    return 'value' in answer
      ? answer.value.inbox.filter((entry) => entry.counted && entry.seenAt === null).length
      : null;
  },
};

type ConversationsAnswer = CallResult<ChatConversationsResult>;
/** Each owner's `chat.conversations` ask in flight, and which reader asked it. */
const conversationsAsked = new WeakMap<
  OperationsClient,
  { readonly by: 'figure' | 'list'; readonly ask: Promise<ConversationsAnswer> }
>();
/** Each owner's refusal of `chat.conversations` (#2617). */
const conversationsRefused = new WeakMap<OperationsClient, ConversationsAnswer>();

/** The owner's kept refusal of `chat.conversations`, or null while none is kept. */
export const conversationsRefusal = (client: OperationsClient): ConversationsAnswer | null =>
  conversationsRefused.get(client) ?? null;

/**
 * The owner's conversations, read for the Team tab's figure or the Chat list.
 * One reader joins the other's ask in flight rather than asking twice, and a
 * refusal is kept for the owner (`conversationsRefusal`).
 */
export function readConversations(
  client: OperationsClient,
  by: 'figure' | 'list',
): Promise<ConversationsAnswer> {
  const held = conversationsAsked.get(client);
  if (held !== undefined && held.by !== by) return held.ask;
  const ask = client
    .read<ChatConversationsResult>('chat.conversations', {})
    .then((answer) => {
      if (isRefusal(answer)) {
        noteRefused(client, 'chat.conversations');
        conversationsRefused.set(client, answer);
      }
      return answer;
    })
    .finally(() => {
      if (conversationsAsked.get(client)?.ask === ask) conversationsAsked.delete(client);
    });
  conversationsAsked.set(client, { by, ask });
  return ask;
}

/** What waits over all the reader's conversations: the sidebar's own rule, summed (#4057). */
const waitingOf: ReadFigure<Waiting> = {
  name: 'chat.conversations',
  hears: true,
  read: async (client) => {
    const answer = await readConversations(client, 'figure');
    if (!('value' in answer)) return null;
    // A group the reader has left keeps no marker for them, so its unread could never clear.
    const joined = answer.value.conversations.filter((each) => each.members.length > 0);
    return {
      unread: joined.reduce((sum, each) => sum + each.unread, 0),
      mentions: joined.reduce((sum, each) => sum + (each.mentions ?? 0), 0),
    };
  },
};

/** Each client's figures being shown, by the read that refreshes them. */
const shownBy = new WeakMap<OperationsClient, Map<() => void, ReadFigure<unknown>>>();

/** Re-read the Team tab's figure now: the reader moved their own marker or sent. */
export function nudgeTeamUnread(client: OperationsClient): void {
  for (const [read, figure] of shownBy.get(client) ?? []) if (figure === waitingOf) read();
}

/** Re-read the bell's figure now: the reader opened an entry, which no live signal tells. */
export function nudgeBell(client: OperationsClient): void {
  for (const [read, figure] of shownBy.get(client) ?? []) if (figure === owedOf) read();
}

function useBoardFigure<T>(
  client: OperationsClient,
  session: Session | null,
  shown: boolean,
  readFigure: ReadFigure<T>,
): T | null {
  const [figure, setFigure] = useState<{ readonly of: Session; readonly n: T } | null>(null);
  // A refusal landing redraws, whichever face is open: the figure below then reads none.
  const [, redraw] = useReducer((turn: number) => turn + 1, 0);
  const refused = wasRefused(client, readFigure.name);
  useEffect(() => {
    if (session === null || !shown || wasRefused(client, readFigure.name)) return;
    let current = true;
    // Reads overlap; an answer older than the one drawn is dropped, any newer one lands.
    let asked = 0;
    let drawn = 0;
    const read = (): void => {
      if (wasRefused(client, readFigure.name)) return;
      const ask = ++asked;
      // An answer the figure cannot take (a malformed body) is no figure.
      void readFigure
        .read(client)
        .catch(() => null)
        .then((n) => {
          // A refusal outranks any figure drawn, however late it lands.
          if (wasRefused(client, readFigure.name)) redraw();
          if (!current || ask < drawn) return n;
          drawn = ask;
          setFigure(n === null ? null : { of: session, n });
          return n;
        });
    };
    read();
    const figures = shownBy.get(client) ?? new Map<() => void, ReadFigure<unknown>>();
    shownBy.set(client, figures.set(read, readFigure));
    const stop = hubOf(client).follow(BOARD, read);
    const deaf = readFigure.hears === true ? hearRead(read) : undefined;
    return () => {
      current = false;
      figures.delete(read);
      stop();
      deaf?.();
    };
  }, [client, session, shown, readFigure]);
  return figure !== null && figure.of === session && !refused ? figure.n : null;
}

/** The owed figure for this session, or null while unread, refused or failed. */
export const useOwedCount = (
  client: OperationsClient,
  session: Session | null,
  shown: boolean,
): number | null => useBoardFigure(client, session, shown, owedOf);

/** What waits in the reader's conversations, for the Team tab, or null while unread, refused or failed. */
export const useTeamWaiting = (
  client: OperationsClient,
  session: Session | null,
  shown: boolean,
): Waiting | null => useBoardFigure(client, session, shown, waitingOf);

/** Its unread messages alone. */
export const useTeamUnread = (
  client: OperationsClient,
  session: Session | null,
  shown: boolean,
): number | null => useTeamWaiting(client, session, shown)?.unread ?? null;
