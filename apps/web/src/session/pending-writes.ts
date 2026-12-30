// SPDX-License-Identifier: AGPL-3.0-only

import type { OperationsClient } from '../operations/client.ts';

/** A detached set of writes, sent only until sign-out's deadline. */
export type PendingWrite = (signal: AbortSignal) => Promise<void>;
type Capture = () => PendingWrite | undefined;
interface Entry {
  readonly capture: Capture;
  /** The questions, in words, whose waiting answer `capture` leaves out for want of a choice. */
  readonly heldBack: () => readonly string[];
}
const registered = new WeakMap<OperationsClient, Set<Entry>>();

export function registerPendingWrites(
  client: OperationsClient,
  capture: Capture,
  heldBack: Entry['heldBack'] = () => [],
): () => void {
  const entry: Entry = { capture, heldBack };
  const entries = registered.get(client) ?? new Set<Entry>();
  entries.add(entry);
  registered.set(client, entries);
  return () => {
    entries.delete(entry);
    if (entries.size === 0 && registered.get(client) === entries) registered.delete(client);
  };
}

/** What signing out now would lose for want of a choice (#3988): asked before it clears. */
export const heldBackWrites = (client: OperationsClient): readonly string[] =>
  [...(registered.get(client) ?? [])].flatMap(({ heldBack }) => heldBack());

/** Capture before clearing the session; sending starts only after it is clear. */
export function takePendingWrites(client: OperationsClient): readonly PendingWrite[] {
  const entries = registered.get(client);
  registered.delete(client);
  return [...(entries ?? [])].flatMap(({ capture }) => {
    const write = capture();
    return write === undefined ? [] : [write];
  });
}
