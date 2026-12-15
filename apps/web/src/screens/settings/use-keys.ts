// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import type { SecretListResult, SecretView } from '../../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';

export type Listing =
  | { readonly state: 'loading' }
  | {
      readonly state: 'shown';
      readonly secrets: readonly SecretView[];
      /** The key held business-wide: only then are Set and Clear offered. */
      readonly canChange: boolean;
    }
  | { readonly state: 'refused'; readonly because: string }
  | { readonly state: 'unavailable'; readonly because: string };

export function useKeys(client: OperationsClient): {
  readonly listing: Listing;
  readonly because: string | null;
  readonly act: (run: () => ReturnType<OperationsClient['mutate']>) => Promise<void>;
} {
  const [listing, setListing] = useState<Listing>({ state: 'loading' });
  const [because, setBecause] = useState<string | null>(null);
  // Only the latest read draws: an older answer, authorised or not, is dropped.
  const latest = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    latest.current += 1;
    const mine = latest.current;
    const answer = await client.read<SecretListResult>('secret.list', {});
    if (mine !== latest.current) return;
    if (isUnavailable(answer)) setListing({ state: 'unavailable', because: answer.because });
    else if (isRefusal(answer))
      setListing({ state: 'refused', because: answer.fixes[0] ?? answer.code });
    else
      setListing({
        state: 'shown',
        secrets: answer.value.secrets,
        canChange: answer.value.canChange,
      });
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  useLiveRefresh(client, undefined, 'secrets', () => {
    void load();
  });

  const act = async (run: () => ReturnType<OperationsClient['mutate']>): Promise<void> => {
    const answer = await run();
    if (isUnavailable(answer)) setBecause(answer.because);
    else if (isRefusal(answer)) setBecause(`${answer.code}: ${answer.names.join(', ')}`);
    else setBecause(null);
    // A newer denial drops the rows and controls at once, whatever the reread does.
    if (isRefusal(answer) && answer.code === 'SCOPE_NOT_GRANTED')
      setListing({ state: 'refused', because: answer.fixes[0] ?? answer.code });
    await load();
  };

  return { listing, because, act };
}
