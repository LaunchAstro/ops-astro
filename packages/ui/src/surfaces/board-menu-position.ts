// SPDX-License-Identifier: AGPL-3.0-only
import { useLayoutEffect, type RefObject } from 'react';

/** Keep the list in its cell for keyboard and outside-click handling, but
 * paint it in the top layer so even a one-row table can still scroll sideways. */
export function useMenuPosition(
  list: RefObject<HTMLUListElement | null>,
  onCancel: (focusBack: boolean) => void,
): void {
  useLayoutEffect(() => {
    const menu = list.current;
    const anchor = menu?.parentElement;
    if (!menu || !anchor) return;
    menu.showPopover?.();
    const place = (): void => {
      const cell = anchor.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      const above = Math.min(clientHeight, cell.top);
      const below = Math.min(clientHeight, clientHeight - cell.bottom);
      menu.style.minWidth = `${String(Math.min(cell.width, clientWidth))}px`;
      menu.style.setProperty('--menu-room', `${String(Math.max(above, below))}px`);
      const box = menu.getBoundingClientRect();
      const top = below >= box.height ? clientHeight - below : above - box.height;
      const left = Math.max(0, Math.min(cell.left, clientWidth - box.width));
      menu.style.top = `${String(top)}px`;
      menu.style.left = `${String(left)}px`;
    };
    place();
    menu.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(anchor);
    // A top-layer menu can outlive its visible anchor when the page or card scrolls.
    const visibility =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            if (entry && !entry.isIntersecting) onCancel(false);
          });
    visibility?.observe(anchor);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer?.disconnect();
      visibility?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      menu.hidePopover?.();
    };
  }, [list, onCancel]);
}
