// SPDX-License-Identifier: AGPL-3.0-only
//
// A questionnaire's section opens at its start (#4337). The button pressed sits at the foot of
// a long section, so without this the next one is drawn with its first questions above the
// screen. The heading takes the focus, as the voice pack's parts do.

import { useEffect, useRef, type RefObject } from 'react';

/** The page's own element: each later change of `open` brings its top and its heading back. */
export function useOpenAtTop(open: number | null): RefObject<HTMLElement | null> {
  const page = useRef<HTMLElement>(null);
  const shown = useRef(open);
  useEffect(() => {
    if (shown.current === open || page.current === null) return;
    shown.current = open;
    const heading = page.current.querySelector<HTMLElement>('.sec__head') ?? page.current;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    page.current.scrollIntoView({ block: 'start' });
  }, [open]);
  return page;
}
