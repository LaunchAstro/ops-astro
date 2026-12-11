// SPDX-License-Identifier: AGPL-3.0-only

import type { OperationsClient } from '../operations/client.ts';

/** A detached set of writes, sent only until sign-out's deadline. */
export type PendingWrite = (signal: AbortSignal) => Promise<void>;
type Capture = () => PendingWrite | undefined;
const registered = new WeakMap<OperationsClient, Set<Capture>>();

export function registerPendingWrites(client: OperationsClient, capture: Capture): () => void {
  const entries = registered.get(client) ?? new Set<Capture>();
  entries.add(capture);
  registered.set(client, entries);
  return () => {
    entries.delete(capture);
    if (entries.size === 0 && registered.get(client) === entries) registered.delete(client);
  };
}

/** Capture before clearing the session; sending starts only after it is clear. */
export function takePendingWrites(client: OperationsClient): readonly PendingWrite[] {
  const entries = registered.get(client);
  registered.delete(client);
  return [...(entries ?? [])].flatMap((capture) => {
    const write = capture();
    return write === undefined ? [] : [write];
  });
}
