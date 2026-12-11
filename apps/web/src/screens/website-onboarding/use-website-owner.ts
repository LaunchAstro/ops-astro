// SPDX-License-Identifier: AGPL-3.0-only
//
// A late action may change this page only while its tab owner and session still hold it.

import { useCallback, useEffect, useRef } from 'react';
import { sessionGeneration, tabOwnerGeneration } from '../../session/token.ts';

export function useWebsiteOwner(): () => boolean {
  const live = useRef(true);
  const owner = useRef({ session: sessionGeneration(), person: tabOwnerGeneration() });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  return useCallback(
    () =>
      live.current &&
      owner.current.session === sessionGeneration() &&
      owner.current.person === tabOwnerGeneration(),
    [],
  );
}
