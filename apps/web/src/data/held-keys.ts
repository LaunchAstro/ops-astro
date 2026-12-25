// SPDX-License-Identifier: AGPL-3.0-only
//
// The keys this session holds, as `session.capabilities` answers them, for the
// frame to hide what a person holds no key for (#2579): a menu item or tab
// they cannot use is not drawn, rather than opened into a refusal. The server
// stays the authority; this only decides what is offered. Until the answer
// lands (or if it fails, or is refused) nothing is hidden, so a slow read never
// hides a page the person may open.

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { CapabilitiesResult } from '../../../../packages/core-wire/src/index.ts';
import { isRefusal, type CallResult, type OperationsClient } from '../operations/client.ts';
import { pageAt } from '../manifest.ts';
import { noteRefused, wasRefused } from './refused-reads.ts';

/** `collection:action` keys held, or null while not known. */
export type HeldKeys = ReadonlySet<string> | null;

const inFlight = new WeakMap<OperationsClient, Promise<CallResult<CapabilitiesResult>>>();

/**
 * `session.capabilities`, joining the read in flight for this client, so the
 * frame and a page that open together ask once (#3781). For a first read only:
 * one asked because something changed must not take an answer begun before it.
 */
export function readOpeningCapabilities(
  client: OperationsClient,
): Promise<CallResult<CapabilitiesResult>> {
  const asked = inFlight.get(client);
  if (asked !== undefined) return asked;
  const asking = client
    .read<CapabilitiesResult>('session.capabilities', {})
    .finally(() => inFlight.delete(client));
  inFlight.set(client, asking);
  return asking;
}

/** Each client's keys, asked once when answered; a failed read is asked again. */
const askedBy = new WeakMap<OperationsClient, Promise<HeldKeys>>();

function keysOf(client: OperationsClient): Promise<HeldKeys> {
  // A refused read is kept for its owner (#2617): the keys stay unknown, not asked again.
  if (wasRefused(client, 'session.capabilities')) return Promise.resolve(null);
  const known = askedBy.get(client);
  if (known !== undefined) return known;
  const asking = readOpeningCapabilities(client).then((answer) => {
    if (isRefusal(answer)) noteRefused(client, 'session.capabilities');
    if (!('value' in answer)) throw new Error('no keys');
    return new Set(answer.value.grants.map((grant) => `${grant.collection}:${grant.action}`));
  });
  askedBy.set(client, asking);
  asking.catch(() => askedBy.delete(client));
  return asking;
}

export function useHeldKeys(client: OperationsClient, signedIn: boolean): HeldKeys {
  const [held, setHeld] = useState<{ readonly of: OperationsClient; readonly keys: HeldKeys }>({
    of: client,
    keys: null,
  });
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    void keysOf(client)
      .then((keys) => {
        answered(client, keys);
        if (live) setHeld({ of: client, keys });
        return null;
      })
      .catch(() => null);
    return () => {
      live = false;
    };
  }, [client, signedIn]);
  return held.of === client ? held.keys : null;
}

/** The keys the agency menu is offered by (#2579) at `bare`; the client face asks for none (MP-2-4). */
export const useFrameKeys = (client: OperationsClient, signedIn: boolean, bare: string): HeldKeys =>
  useHeldKeys(client, signedIn && pageAt(bare)?.page.namespace !== 'portal');

/** Whether `key` may be offered: held, or not yet known. */
export const mayOffer = (held: HeldKeys, key: string | undefined): boolean =>
  key === undefined || held === null || held.has(key);

/** Each client's keys once the frame's read answered them, for screens that never ask (#2605). */
const answeredBy = new WeakMap<OperationsClient, ReadonlySet<string>>();
const onAnswer = new Set<() => void>();

function answered(client: OperationsClient, keys: HeldKeys): void {
  if (keys === null || answeredBy.get(client) === keys) return;
  answeredBy.set(client, keys);
  for (const tell of onAnswer) tell();
}

const followAnswers = (tell: () => void): (() => void) => {
  onAnswer.add(tell);
  return () => {
    onAnswer.delete(tell);
  };
};

/**
 * The keys the frame's own read answered for `client`, or null until it has:
 * this asks nothing, so a screen drawn without the frame (or before its answer)
 * reads as it always did.
 */
export const useAnsweredKeys = (client: OperationsClient): HeldKeys =>
  useSyncExternalStore(
    followAnswers,
    () => answeredBy.get(client) ?? null,
    () => null,
  );
