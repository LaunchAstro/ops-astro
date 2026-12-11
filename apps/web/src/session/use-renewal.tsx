// SPDX-License-Identifier: AGPL-3.0-only
//
// A renewable sign-in's tab, kept while it is used (`idle-keeper.ts`): the
// keeper runs while the tab holds a renewable session, hears the person's keys
// and mouse, and draws the idle warning from 5 minutes before the idle end.
// The warning's button is input, as any key or movement is. A session the
// server ends is handed to the application's one ending (`App.tsx`), with the
// session the keeper was started for, so a late answer never ends a newer one.
// The refusal says which ending it was (`AUTH_SESSION_IDLE` at the idle end).
// An ordinary call refused as expired comes here first (`refused`): the
// keeper renews, and ends the session only on the renewal's refusal.

import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { WireRefusal } from '../operations/results.ts';
import { IdleKeeper } from './idle-keeper.ts';
import { renewSession } from './renewal-calls.ts';
import type { ApiRoute } from './sign-in.ts';
import type { Session } from './token.ts';

/** What counts as the person's input: a key, the mouse or a touch. Reads and polls never do. */
const INPUT = ['keydown', 'pointerdown', 'mousemove', 'wheel', 'touchstart'] as const;

export interface Renewing {
  /** The idle warning, while it shows. */
  readonly idleWarning: ReactElement | null;
  /**
   * A call made for `from` refused as expired: true when `from`'s keeper took
   * it, to renew first; false when no keeper runs for it.
   */
  readonly refused: (from: Session) => boolean;
}

export function useRenewal(
  session: Session | null,
  route: ApiRoute,
  onEnded: (from: Session, refusal: WireRefusal) => void,
): Renewing {
  const [endsAtMs, setEndsAtMs] = useState<number | null>(null);
  const keeper = useRef<{ readonly running: IdleKeeper; readonly from: Session } | null>(null);
  const kept = useRef({ route, onEnded });
  kept.current = { route, onEnded };
  const from = session?.renewable === true && session.sessionId !== undefined ? session : null;

  useEffect(() => {
    if (from?.sessionId === undefined) return;
    const renewing = { businessKey: from.businessKey, sessionId: from.sessionId };
    const running = new IdleKeeper({
      renew: async (ago) => await renewSession(kept.current.route, renewing, ago),
      onWarning: setEndsAtMs,
      onEnded: (refusal) => {
        kept.current.onEnded(from, refusal);
      },
    });
    const own = { running, from };
    keeper.current = own;
    const heard = (): void => {
      running.input();
    };
    for (const kind of INPUT) globalThis.addEventListener(kind, heard, { passive: true });
    running.start();
    return () => {
      for (const kind of INPUT) globalThis.removeEventListener(kind, heard);
      running.stop();
      if (keeper.current === own) keeper.current = null;
      setEndsAtMs(null);
    };
  }, [from]);

  const refused = (refusedFor: Session): boolean => {
    if (keeper.current?.from !== refusedFor) return false;
    keeper.current.running.refused();
    return true;
  };
  const idleWarning =
    endsAtMs === null ? null : (
      <IdleWarning endsAtMs={endsAtMs} onStay={() => keeper.current?.running.input()} />
    );
  return { idleWarning, refused };
}

const twoDigits = (value: number): string => String(value).padStart(2, '0');

/** The warning: how long is left, and the button that keeps the person signed in. */
function IdleWarning(props: { readonly endsAtMs: number; readonly onStay: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const ticking = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(ticking);
    };
  }, []);
  const left = Math.max(0, Math.ceil((props.endsAtMs - now) / 1000));
  const shown = `${String(Math.floor(left / 60))}:${twoDigits(left % 60)}`;
  return (
    <div className="idle-warning banner banner--warn" role="alertdialog" data-idle-warning="">
      <p className="banner__body" aria-live="polite">
        There has been no activity in this sign-in for a while. You will be signed out in {shown}.
        Your unsaved task and brand voice drafts stay in this tab.
      </p>
      <button className="btn btn--primary" type="button" onClick={props.onStay}>
        Stay signed in
      </button>
    </div>
  );
}
