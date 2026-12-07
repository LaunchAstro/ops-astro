// SPDX-License-Identifier: AGPL-3.0-only
//
// #2596: where each page was scrolled to, so a page come back to opens where
// it was left and a page not seen before opens at the top.
//
// A page is its path: a move inside one page (its query, a filter or a chosen
// row, or its fragment) leaves the scroll alone. Positions are held in memory
// for the grant the application renders under; a new grant key starts every
// page at the top. A page whose kept answer draws at once (`kept-reads.ts`)
// is scrolled in the frame that mounts it. One still drawing (its other reads
// land after its first frame) is scrolled again as it grows, for three seconds
// at most, and never after the person has scrolled it themselves, or something
// else (a row the address names) has.

import { useEffect, useLayoutEffect, useRef } from 'react';

/** The page's scrolling: the window's, in the application. */
export interface Scroller {
  /** How far it is scrolled. */
  readonly y: () => number;
  /** How far it can scroll. */
  readonly room: () => number;
  readonly to: (y: number) => void;
  /** Run once before the next paint; the returned function cancels it. */
  readonly frame: (run: () => void) => () => void;
  /** Hear every scroll until the returned function is called. */
  readonly onScroll: (run: () => void) => () => void;
}

/** How long a page still drawing is waited for before its place is let go. */
const PATIENCE_MS = 3000;

const page = (): Element => document.scrollingElement ?? document.documentElement;

function windowScroller(): Scroller {
  return {
    y: () => page().scrollTop,
    room: () => page().scrollHeight - page().clientHeight,
    to: (y) => {
      page().scrollTop = y;
    },
    frame: (run) => {
      const id = requestAnimationFrame(run);
      return () => {
        cancelAnimationFrame(id);
      };
    },
    onScroll: (run) => {
      window.addEventListener('scroll', run, { passive: true });
      return () => {
        window.removeEventListener('scroll', run);
      };
    },
  };
}

const pathOf = (address: string): string => address.split(/[?#]/u)[0] ?? address;

export function useKeptScroll(address: string, grantKey: string, given?: Scroller): void {
  const scroller = useRef<Scroller | null>(given ?? null);
  const path = pathOf(address);
  const held = useRef<{ grantKey: string; at: Map<string, number> }>({ grantKey, at: new Map() });
  if (held.current.grantKey !== grantKey) held.current = { grantKey, at: new Map() };
  /** The page the scroll belongs to now, moved in the commit that draws another. */
  const here = useRef(path);
  /** The page and grant last placed: a new grant at the same path is a new place. */
  const placed = useRef(`${grantKey} ${path}`);

  // Every scroll is the page's in hand: the person's, the browser's own, or ours.
  useEffect(() => {
    scroller.current ??= windowScroller();
    const tab = scroller.current;
    return tab.onScroll(() => {
      held.current.at.set(here.current, tab.y());
    });
  }, []);

  useLayoutEffect(() => {
    if (placed.current === `${grantKey} ${path}`) return;
    placed.current = `${grantKey} ${path}`;
    here.current = path;
    scroller.current ??= windowScroller();
    const tab = scroller.current;
    const target = held.current.at.get(path) ?? 0;
    let set = Math.min(target, Math.max(tab.room(), 0));
    tab.to(set);
    if (set === target) return;
    const until = performance.now() + PATIENCE_MS;
    let cancel = (): void => {};
    const again = (): void => {
      // Somebody else moved it: their place wins.
      const moved = Math.abs(tab.y() - set) > 1;
      if (moved || here.current !== path || performance.now() > until) return;
      set = Math.min(target, Math.max(tab.room(), 0));
      tab.to(set);
      if (set !== target) cancel = tab.frame(again);
    };
    cancel = tab.frame(again);
    return () => {
      cancel();
    };
  }, [path, grantKey]);
}
