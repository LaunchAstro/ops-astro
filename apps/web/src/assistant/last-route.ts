// SPDX-License-Identifier: AGPL-3.0-only
//
// The route the Agent drawer was last drawn on, for the address it is on now (#3100). An address
// no route matches keeps the drawer mounted under the route it came from, held to resends only
// (`unmatched` in `views/assistant.tsx`), so an uncertain question keeps its identity through a
// wrong link and back. It is remembered per grant key: a change of business, person or session
// remembers nothing, so a page that matches no route right after sign-in draws no drawer.

import { useRef } from 'react';
import type { RouteId } from '../routes.ts';

export function useLastRoute(matched: RouteId | null, grantKey: string): RouteId | null {
  const last = useRef<{ readonly grantKey: string; readonly route: RouteId } | null>(null);
  if (matched !== null) last.current = { grantKey, route: matched };
  else if (last.current?.grantKey !== grantKey) last.current = null;
  return last.current?.route ?? null;
}
