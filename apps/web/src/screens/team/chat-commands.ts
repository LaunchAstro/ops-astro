// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useEffect, useRef } from 'react';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { nudgeTeamUnread } from '../../data/dock-counts.ts';
import { describeFailure } from '../../records/submit.ts';
import type { ChatCommand } from './commands.ts';

export type ChatRun = (
  name: ChatCommand,
  body: Readonly<Record<string, unknown>>,
  options?: Parameters<OperationsClient['mutate']>[2],
) => ReturnType<OperationsClient['mutate']>;

interface Attempt {
  readonly operationId: string;
  unanswered: boolean;
  pending?: ReturnType<OperationsClient['mutate']>;
}

/** A transport change retires delivery, but the same sign-in keeps its retry identities. */
export function useChatCommands(
  client: OperationsClient,
  grantKey: string,
  refresh: (() => void) | undefined,
  say: (because: string | null) => void,
): ChatRun {
  const intents = useRef({ owner: grantKey, attempts: new Map<string, Attempt>() });
  if (intents.current.owner !== grantKey) {
    intents.current = { owner: grantKey, attempts: new Map() };
  }
  const delivery = useDelivery(client, grantKey);
  const current = delivery.current;
  const { attempts } = intents.current;
  return useCallback(
    (name, body, options) => {
      if (delivery.current !== current || !current.active) {
        return Promise.resolve({ unavailable: true, because: 'This chat is no longer open.' });
      }
      const key = options?.operationId ?? JSON.stringify([name, body, options?.expectedRevision]);
      const attempt = attempts.get(key) ?? {
        operationId: options?.operationId ?? client.newOperationId(),
        unanswered: false,
      };
      if (attempt.pending !== undefined) return attempt.pending;
      attempts.set(key, attempt);
      current.latest += 1;
      const sequence = current.latest;
      say(null);
      const pending = client
        .mutate(name, body, { ...options, operationId: attempt.operationId })
        .then((answer) => {
          const result = answerOf(attempt, answer);
          delete attempt.pending;
          if (!attempt.unanswered) attempts.delete(key);
          if (delivery.current !== current || !current.active) return result;
          const failed = describeFailure(result);
          if (sequence === current.latest) say(failed);
          if (failed === null) {
            refresh?.();
            nudgeTeamUnread(client);
          }
          return result;
        });
      attempt.pending = pending;
      return pending;
    },
    [attempts, client, current, refresh, say],
  );
}

function useDelivery(client: OperationsClient, grantKey: string) {
  const delivery = useRef({ client, grantKey, active: true, latest: 0 });
  if (delivery.current.client !== client || delivery.current.grantKey !== grantKey) {
    delivery.current = { client, grantKey, active: true, latest: 0 };
  }
  const current = delivery.current;
  useEffect(() => {
    current.active = true;
    return () => {
      current.active = false;
    };
  }, [current]);
  return delivery;
}

/** A refusal on retry can withhold a committed success rather than settle it. */
function answerOf(attempt: Attempt, answer: Awaited<ReturnType<ChatRun>>) {
  const result =
    attempt.unanswered && isRefusal(answer)
      ? { unavailable: true as const, because: describeFailure(answer) ?? '' }
      : answer;
  attempt.unanswered = isUnavailable(result);
  return result;
}
