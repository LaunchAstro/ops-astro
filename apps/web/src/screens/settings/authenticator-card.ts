// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the authenticator card is, for a link that opens it: its place in the
// Settings address, and bringing the card into view where it is drawn.

import { useEffect } from 'react';

const CARD = '[data-factor="panel"]';
const ACTS = ['pointerdown', 'wheel', 'touchmove', 'keydown'] as const;

export const AUTHENTICATOR_HASH = '#authenticator';

/** Scrolls to the card and moves focus to it; false when no card is on the page. */
export function showAuthenticatorCard(): boolean {
  const card = document.querySelector<HTMLElement>(CARD);
  if (card === null) return false;
  card.scrollIntoView?.({ block: 'center' });
  card.focus({ preventScroll: true });
  return true;
}

/**
 * Settings grows above the card as its answers land, which pushes the card out
 * of view: brings it back each time, until the person does anything.
 */
function holdInView(): () => void {
  const card = document.querySelector<HTMLElement>(CARD);
  const page = card?.parentElement;
  if (!page || typeof ResizeObserver === 'undefined') return () => {};
  const grown = new ResizeObserver(() => {
    card.scrollIntoView({ block: 'center' });
  });
  const stop = (): void => {
    grown.disconnect();
    for (const act of ACTS) window.removeEventListener(act, stop);
  };
  grown.observe(page);
  for (const act of ACTS) window.addEventListener(act, stop, { passive: true });
  return stop;
}

export interface AskedCard {
  /** The address asked for this card (`AUTHENTICATOR_HASH`). */
  readonly asked?: boolean;
}

export function useAskedCard(asked: boolean | undefined): void {
  useEffect(() => {
    if (asked !== true || !showAuthenticatorCard()) return;
    return holdInView();
  }, [asked]);
}
