// SPDX-License-Identifier: AGPL-3.0-only
//
// When a reader has seen messages (#4055, spec #4047): the newest one is on
// their screen, to its last line, in a window they have in front. A window
// behind another, a hidden tab, or a newest message scrolled out of sight has
// shown them nothing. Everything before the newest counts as seen with it.

import { useEffect, useRef, type RefObject } from 'react';

/** Enough steps that a short message's last line is noticed as it scrolls in. */
const STEPS = Array.from({ length: 21 }, (_, step) => step / 20);

/** Whether this browser can tell what is on screen; where it can, nothing else reads a message. */
export const tellsWhatIsShown = (): boolean => typeof IntersectionObserver !== 'undefined';

const inFront = (): boolean => document.visibilityState === 'visible' && document.hasFocus();

const rowOf = (host: HTMLElement, id: string): HTMLElement | undefined =>
  [...host.querySelectorAll<HTMLElement>('[data-message], [data-comment-id]')].find(
    (row) => row.dataset['message'] === id || row.dataset['commentId'] === id,
  );

const lastLineShown = (entry: IntersectionObserverEntry): boolean =>
  entry.isIntersecting && entry.intersectionRect.bottom >= entry.boundingClientRect.bottom - 1;

/** Watches one row until its last line is on screen in a window in front, then tells once. */
function watch(row: HTMLElement, tell: () => void | Promise<boolean>) {
  let shown = false;
  let near = false;
  let told = false;
  const look = (): void => {
    if (told || !shown || !inFront()) return;
    told = true;
    const again = (): void => {
      told = false;
    };
    // Not taken: the next look, a focus, a scroll or a click, tries it again.
    void Promise.resolve(tell()).then((taken) => {
      if (taken === false) again();
      return taken;
    }, again);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1);
      if (entry === undefined) return;
      near = entry.isIntersecting;
      shown = lastLineShown(entry);
      look();
    },
    { threshold: STEPS },
  );
  observer.observe(row);
  // A row taller than the screen crosses no step as its end scrolls in: ask afresh.
  const onScroll = (): void => {
    if (told || !near) return;
    observer.unobserve(row);
    observer.observe(row);
  };
  window.addEventListener('focus', look);
  document.addEventListener('visibilitychange', look);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return {
    look,
    stop: (): void => {
      observer.disconnect();
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
      document.removeEventListener('scroll', onScroll, { capture: true });
    },
  };
}

/**
 * Calls `onSeen` once the message `newest` in `host` is seen, and again for each
 * new `receipt`, which names what seeing it now would mark. With no receipt
 * there is nothing to mark. A false answer is tried again at the next look.
 *
 * The returned `look` looks at once, for a click or a focus inside the messages,
 * and says whether this browser can tell what is on screen: only where it cannot
 * does the caller keep its own rule, a click or a focus reads. A moment when
 * nothing is watched yet is no such case. A thread takes the focus as it opens,
 * before the first watch, and that has shown nobody the conversation behind it.
 */
export function useSeen(
  host: RefObject<HTMLElement | null>,
  newest: string | null,
  receipt: string | null,
  onSeen: () => void | Promise<boolean>,
): () => boolean {
  const tell = useRef(onSeen);
  const watching = useRef<{ readonly look: () => void } | null>(null);
  useEffect(() => {
    tell.current = onSeen;
  });
  useEffect(() => {
    if (newest === null || receipt === null || host.current === null) return;
    if (!tellsWhatIsShown()) return;
    const row = rowOf(host.current, newest);
    if (row === undefined) return;
    const watched = watch(row, () => tell.current());
    watching.current = watched;
    return () => {
      watching.current = null;
      watched.stop();
    };
  }, [host, newest, receipt]);
  return () => {
    watching.current?.look();
    return tellsWhatIsShown();
  };
}
