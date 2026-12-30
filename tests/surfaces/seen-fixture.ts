// SPDX-License-Identifier: AGPL-3.0-only
//
// A screen for #4055's web suites: jsdom lays nothing out, so a case says which
// row's last line is on screen, and whether the window is in front.

import { act } from 'react';
import { vi } from 'vitest';

class Watcher {
  static readonly all = new Set<Watcher>();
  readonly rows = new Set<Element>();
  readonly #tell: IntersectionObserverCallback;
  constructor(tell: IntersectionObserverCallback) {
    this.#tell = tell;
    Watcher.all.add(this);
  }
  observe(row: Element): void {
    this.rows.add(row);
  }
  unobserve(row: Element): void {
    this.rows.delete(row);
  }
  disconnect(): void {
    this.rows.clear();
    Watcher.all.delete(this);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  /** The row crosses into view, whole or by its first lines only. */
  cross(row: Element, whole: boolean): void {
    const entry = {
      target: row,
      isIntersecting: true,
      boundingClientRect: { bottom: 100 },
      intersectionRect: { bottom: whole ? 100 : 60 },
    } as unknown as IntersectionObserverEntry;
    this.#tell([entry], this as unknown as IntersectionObserver);
  }
}

const idOf = (row: Element): string | undefined =>
  (row as HTMLElement).dataset['message'] ?? (row as HTMLElement).dataset['commentId'];

export function screen() {
  let front = true;
  vi.stubGlobal('IntersectionObserver', Watcher);
  vi.spyOn(document, 'hasFocus').mockImplementation(() => front);
  return {
    /** The ids of the rows waited for now. */
    watched: (): (string | undefined)[] =>
      [...Watcher.all].flatMap((one) => [...one.rows].map((row) => idOf(row))),
    show: async (id: string, whole = true): Promise<void> => {
      await act(async () => {
        for (const one of Watcher.all)
          for (const row of one.rows) if (idOf(row) === id) one.cross(row, whole);
        await Promise.resolve();
      });
    },
    behind: (): void => {
      front = false;
    },
    bringToFront: async (): Promise<void> => {
      front = true;
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
      });
    },
    restore: (): void => {
      Watcher.all.clear();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    },
  };
}
