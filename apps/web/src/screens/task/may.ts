// SPDX-License-Identifier: AGPL-3.0-only
//
// What the signed-in person may do on a task page, so a button the server
// would refuse them is never drawn (#3781). It is `session.capabilities`, the
// server's own answer, read again when the account's live topic moves. Each
// control names the grants its command asks for (`surface.ts`, and `propose.ts`
// for the write a restart's new proposal needs).
//
// The answer names what the person holds, not on which records, so a grant that
// covers another task alone still draws the button here; the server then refuses
// it and the control quotes the refusal. A read that did not arrive decides
// nothing: no button is drawn, and `unread` lets the page say so and ask again.

import { useRef } from 'react';
import type { CapabilitiesResult } from '../../../../../packages/core-wire/src/index.ts';
import { readOpeningCapabilities } from '../../data/held-keys.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { OperationsClient } from '../../operations/client.ts';

export interface TaskMay {
  /** Confirm delete or Keep. Null until the server has said. */
  readonly answerDelete: boolean | null;
  readonly restart: boolean;
  readonly propose: boolean;
  readonly topUp: boolean;
  /** The first read failed: nothing is known, and `reload` asks again. */
  readonly unread: boolean;
  readonly reload: () => void;
}

export function useTaskMay(client: OperationsClient, grantKey: string): TaskMay {
  // The first ask joins the frame's, so the page opens with no read of its own for it.
  const opening = useRef(true);
  const { state, reload, refresh } = useRead<CapabilitiesResult>({
    grantKey,
    run: () => {
      const first = opening.current;
      opening.current = false;
      return first
        ? readOpeningCapabilities(client)
        : client.read<CapabilitiesResult>('session.capabilities', {});
    },
    // Not the client: a step-up brings a new one for the same person, and a reset
    // read would close the top-up that is waiting to be sent again through it.
    deps: [],
  });
  useLiveRefresh(client, grantKey, 'account', refresh);
  // The last answer stands through a re-read and an outage; a refusal ends it.
  const last = useRef<CapabilitiesResult | null>(null);
  if (state.outcome === 'ready' || state.outcome === 'empty') last.current = state.value;
  if (state.outcome === 'denied') last.current = null;
  const answer = last.current;
  const grants = answer?.grants ?? [];
  const holds = (collection: string, action: string): boolean =>
    grants.some((grant) => grant.collection === collection && grant.action === action);
  const known = answer !== null || state.outcome === 'denied';
  const decide = holds('task', 'decide');
  const write = holds('task', 'write');
  return {
    answerDelete: known ? decide : null,
    restart: decide && write,
    propose: write,
    topUp: holds('billing', 'decide'),
    unread: answer === null && state.outcome === 'unavailable',
    reload,
  };
}
