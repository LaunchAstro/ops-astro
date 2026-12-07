// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596: what the application keeps between pages for the grant it renders
// under: each kept read's last answer (`kept-reads.ts`, #2616) and each page's
// scroll (`kept-scroll.ts`). Both are emptied when the grant key changes, in
// the render that sees it. The open rail panel and the running timer are held
// above the pages already (the dock and the timer custody), so they need
// nothing here.

import type { ReactElement, ReactNode } from 'react';
import { KeptReadsContext, useKeptReads } from '../data/kept-reads.ts';
import { useKeptScroll } from './kept-scroll.ts';

export function KeptPages(props: {
  readonly grantKey: string;
  /** The provider session: signing in again keeps the grant key but not the kept reads. */
  readonly sessionId?: string | undefined;
  /** The address in hand; only its path decides the scroll. */
  readonly path: string;
  readonly children: ReactNode;
}): ReactElement {
  const kept = useKeptReads(props.grantKey, props.sessionId);
  useKeptScroll(props.path, props.grantKey);
  return <KeptReadsContext.Provider value={kept}>{props.children}</KeptReadsContext.Provider>;
}
