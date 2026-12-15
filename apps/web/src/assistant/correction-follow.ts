// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect } from 'react';
import type { Correction } from './correction-desks.ts';

/** How often an approved or accepted card reads its correction again. */
export const FOLLOW_MS = 3000;

/** Reads each approved or accepted correction under `at` again every `FOLLOW_MS`. */
export function useFollowing(
  list: readonly Correction[],
  at: string,
  read: (key: string, id: string) => Promise<boolean>,
): void {
  const following = list
    .filter((each) => each.state === 'approved')
    .map((each) => each.correctionId)
    .join(' ');
  useEffect(() => {
    if (following === '') return;
    const timer = setInterval(() => {
      for (const id of following.split(' ')) void read(at, id);
    }, FOLLOW_MS);
    return () => {
      clearInterval(timer);
    };
    // The timer restarts only when the desk or the followed corrections change.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [at, following]);
}
