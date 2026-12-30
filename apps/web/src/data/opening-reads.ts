// SPDX-License-Identifier: AGPL-3.0-only
import type { PersonListResult } from '../../../../packages/core-wire/src/index.ts';
import type { CallResult, OperationsClient } from '../operations/client.ts';
import { tabOwnerGeneration } from '../session/token.ts';

// Sibling mount effects can share a request. Stop sharing before the answer
// arrives so a later refresh or retry never waits on an earlier, stalled read.
function together<T>(read: (client: OperationsClient) => Promise<CallResult<T>>) {
  const opening = new WeakMap<
    OperationsClient,
    { grantKey: string; tab: number; answer: Promise<CallResult<T>> }
  >();
  return (client: OperationsClient, grantKey: string) => {
    const tab = tabOwnerGeneration();
    const current = opening.get(client);
    if (current?.grantKey === grantKey && current.tab === tab) return current.answer;
    const answer = read(client);
    opening.set(client, { grantKey, tab, answer });
    queueMicrotask(() => opening.delete(client));
    return answer;
  };
}

export const readOpeningPreferences = together((client) =>
  client.read<{
    readonly preferences?: unknown;
    readonly secondFactor?: unknown;
    readonly secondFactorReset?: unknown;
  }>('preference.read', {}),
);

export const readOpeningPeople = together((client) =>
  client.read<PersonListResult>('person.list', {}),
);
