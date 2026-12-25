// SPDX-License-Identifier: AGPL-3.0-only
//
// The page header's height, published as `--chrome-h` on the content column.
// Rows that stay in place while a page scrolls (the board's filter row and
// table heads, the Work log's dates) stop below the header by it. The dock is
// outside that column, so a panel's own scroller keeps the zero fallback.

import { useLayoutEffect, useRef, type RefObject } from 'react';

export function useChromeHeight(): RefObject<HTMLDivElement | null> {
  const chrome = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const header = chrome.current;
    const column = header?.closest<HTMLElement>('.main');
    if (header === null || !column) return;
    const measure = (): void => {
      // Rounded down: a gap of part of a pixel would show the rows behind it.
      const height = Math.floor(header.getBoundingClientRect().height);
      column.style.setProperty('--chrome-h', `${String(height)}px`);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  return chrome;
}
