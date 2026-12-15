// SPDX-License-Identifier: AGPL-3.0-only
//
// The keys this session holds, as `session.capabilities` answers them, for the
// frame to hide what a person holds no key for (#2579): a menu item or tab
// they cannot use is not drawn, rather than opened into a refusal. The server
// stays the authority; this only decides what is offered. Until the answer
// lands (or if it fails, or is refused) nothing is hidden, so a slow read never
// hides a page the person may open.

import { useFace } from '../face.tsx';
import { useLiveRefresh } from './live-refresh.ts';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { CapabilitiesResult } from '../../../../packages/core-wire/src/index.ts';
import { isRefusal, type OperationsClient } from '../operations/client.ts';
import { pageAt } from '../manifest.ts';
import { noteRefused, wasRefused } from './refused-reads.ts';

/** `collection:action` keys held, or null while not known. */
export type HeldKeys = ReadonlySet<string> | null;

/** Each client's keys, asked once when answered; a failed read is asked again. */
const askedBy = new WeakMap<OperationsClient, Promise<HeldKeys>>();

function keysOf(client: OperationsClient, fresh = false): Promise<HeldKeys> {
  // A refused read is kept for its owner (#2617): the keys stay unknown, not asked again.
  if (!fresh && wasRefused(client, 'session.capabilities')) return Promise.resolve(null);
  const known = askedBy.get(client);
  if (known !== undefined) return known;
  const asking = client.read<CapabilitiesResult>('session.capabilities', {}).then((answer) => {
    if (isRefusal(answer)) noteRefused(client, 'session.capabilities');
    if (!('value' in answer)) throw new Error('no keys');
    return new Set(answer.value.grants.map((grant) => `${grant.collection}:${grant.action}`));
  });
  askedBy.set(client, asking);
  asking.catch(() => askedBy.delete(client));
  return asking;
}

export function useHeldKeys(client: OperationsClient, signedIn: boolean): HeldKeys {
  const agency = useFace().face === 'agency';
  const [version, setVersion] = useState(0);
  useLiveRefresh(
    client,
    undefined,
    'account',
    () => {
      askedBy.delete(client);
      setVersion((n) => n + 1);
    },
    signedIn && agency,
  );
  const [held, setHeld] = useState<{ readonly of: OperationsClient; readonly keys: HeldKeys }>({
    of: client,
    keys: null,
  });
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    void keysOf(client, version > 0)
      .then((keys) => {
        if (live) {
          answered(client, keys);
          setHeld({ of: client, keys });
        }
        return null;
      })
      .catch(() => {
        if (live) {
          answered(client, null);
          setHeld({ of: client, keys: null });
        }
        return null;
      });
    return () => {
      live = false;
    };
  }, [client, signedIn, version]);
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
  if (answeredBy.get(client) === keys) return;
  if (keys === null) answeredBy.delete(client);
  else answeredBy.set(client, keys);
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
