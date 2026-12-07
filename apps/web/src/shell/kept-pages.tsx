// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596: what the application keeps between pages for the grant it renders
// under: each page's scroll (`kept-scroll.ts`), emptied when the grant key
// changes. The open rail panel and the running timer are held above the pages
// already (the dock and the timer custody), so they need nothing here. Read
// answers are not kept: each page reads afresh.

import type { ReactElement, ReactNode } from 'react';
import { useKeptScroll } from './kept-scroll.ts';

export function KeptPages(props: {
  readonly grantKey: string;
  /** The address in hand; only its path decides the scroll. */
  readonly path: string;
  readonly children: ReactNode;
}): ReactElement {
  useKeptScroll(props.path, props.grantKey);
  return <>{props.children}</>;
}
