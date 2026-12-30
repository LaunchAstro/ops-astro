// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useEffect, useRef } from 'react';
import {
  isRefusal,
  isUnavailable,
  type OperationsClient,
  type WireRefusal,
} from '../../operations/client.ts';
import { nudgeTeamUnread } from '../../data/dock-counts.ts';
import { sayRead } from '../../data/read-elsewhere.ts';
import { describeFailure } from '../../records/submit.ts';
import type { BeginNotice } from './chat-notice.ts';
import type { ChatCommand } from './commands.ts';

type Body = Readonly<Record<string, unknown>>;
type Options = Parameters<OperationsClient['mutate']>[2];
type MembershipOf = (conversationId: string) => string | null | undefined;

export type ChatRun = (
  name: ChatCommand,
  body: Body,
  options?: Options,
) => ReturnType<OperationsClient['mutate']>;

interface Attempt {
  readonly operationId: string;
  unanswered: boolean;
  pending?: ReturnType<OperationsClient['mutate']>;
}

interface IntentTable {
  readonly owner: string;
  readonly attempts: Map<string, Attempt>;
  readonly latest: Map<string, string>;
  readonly windows: Map<string, string | null>;
}

const tableFor = (owner: string): IntentTable => ({
  owner,
  attempts: new Map(),
  latest: new Map(),
  windows: new Map(),
});

/** Only edits to the same name or person's membership supersede an unanswered edit. */
function targetsFor(name: ChatCommand, body: Body): readonly string[] {
  const id = body['conversationId'];
  if (typeof id !== 'string') return [];
  if (name === 'chat.rename_group') return [JSON.stringify([name, id])];
  if (name !== 'chat.change_members') return [];
  const add = Array.isArray(body['add']) ? body['add'] : [];
  const remove = Array.isArray(body['remove']) ? body['remove'] : [];
  return [...add, ...remove].map((person) => JSON.stringify([name, id, person]));
}

/** A different action on the same target starts a new intent, even if an earlier answer was lost. */
function intentFor(
  table: IntentTable,
  client: OperationsClient,
  name: ChatCommand,
  body: Body,
  options: Options,
  joinedAt: string | null | undefined,
) {
  const id = body['conversationId'];
  if (typeof id === 'string' && joinedAt !== undefined) table.windows.set(id, joinedAt);
  const window = typeof id === 'string' ? table.windows.get(id) : undefined;
  const key =
    options?.operationId ?? JSON.stringify([name, body, options?.expectedRevision, window]);
  if (options?.operationId === undefined) {
    for (const target of targetsFor(name, body)) {
      const previous = table.latest.get(target);
      if (previous !== undefined && previous !== key) table.attempts.delete(previous);
      table.latest.set(target, key);
    }
  }
  const attempt = table.attempts.get(key) ?? {
    operationId: options?.operationId ?? client.newOperationId(),
    unanswered: false,
  };
  return { key, attempt };
}

/** A transport change retires delivery, but the same sign-in keeps its retry identities. */
export function useChatCommands(
  client: OperationsClient,
  grantKey: string,
  refresh: (() => void) | undefined,
  begin: BeginNotice,
  membershipOf?: MembershipOf,
): ChatRun {
  const intents = useRef(tableFor(grantKey));
  if (intents.current.owner !== grantKey) intents.current = tableFor(grantKey);
  const delivery = useDelivery(client, grantKey);
  const current = delivery.current;
  const table = intents.current;
  const { attempts } = table;
  return useCallback(
    (name, body, options) => {
      if (delivery.current !== current || !current.active) {
        return Promise.resolve({ unavailable: true, because: 'This chat is no longer open.' });
      }
      const id = body['conversationId'];
      const joinedAt = typeof id === 'string' ? membershipOf?.(id) : undefined;
      const { key, attempt } = intentFor(table, client, name, body, options, joinedAt);
      if (attempt.pending !== undefined) return attempt.pending;
      attempts.set(key, attempt);
      const say = begin(
        name === 'chat.mark_read' && typeof id === 'string'
          ? { conversationId: id, joinedAt }
          : 'action',
      );
      const pending = client
        .mutate(name, body, { ...options, operationId: attempt.operationId })
        .then((answer) => {
          const result = answerOf(name, attempt, answer);
          delete attempt.pending;
          if (!attempt.unanswered && attempts.get(key) === attempt) attempts.delete(key);
          if (delivery.current !== current || !current.active) return result;
          const failed = describeFailure(result);
          say(failed);
          if (failed === null) {
            refresh?.();
            nudgeTeamUnread(client);
            if (name === 'chat.mark_read') sayRead();
          }
          return result;
        });
      attempt.pending = pending;
      return pending;
    },
    [attempts, begin, client, current, membershipOf, refresh, table],
  );
}

function useDelivery(client: OperationsClient, grantKey: string) {
  const delivery = useRef({ client, grantKey, active: true });
  if (delivery.current.client !== client || delivery.current.grantKey !== grantKey) {
    delivery.current = { client, grantKey, active: true };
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

/** A refusal can hide a committed send unless it confirms the body was invalid. */
export function invalidMessageBody(answer: WireRefusal): boolean {
  return (
    answer.code === 'FIELD_VALUE_INVALID' && answer.names.length === 1 && answer.names[0] === 'body'
  );
}

function answerOf(name: ChatCommand, attempt: Attempt, answer: Awaited<ReturnType<ChatRun>>) {
  const invalidMessage =
    (name === 'chat.send_direct' || name === 'chat.send_group') &&
    isRefusal(answer) &&
    invalidMessageBody(answer);
  const result =
    attempt.unanswered && isRefusal(answer) && !invalidMessage
      ? { unavailable: true as const, because: describeFailure(answer) ?? '' }
      : answer;
  attempt.unanswered = isUnavailable(result);
  return result;
}
