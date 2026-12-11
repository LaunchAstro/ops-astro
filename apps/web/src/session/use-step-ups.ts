// SPDX-License-Identifier: AGPL-3.0-only
//
// The money step-up and signing in again (C59), as App hands them to the
// screens: the tab moves to the new sign-in without going anywhere, and only
// while the session that asked is still the one in hand. A password sign-in (a
// client's, or a set-up's) is a new provider session, so the old one is signed
// out once the tab has moved. A renewable session asks for a renewable cookie
// again in its business, so a step-up keeps it renewing. Moved whole from
// App.tsx to keep that file under the line limit.

import type { MutableRefObject } from 'react';
import type { OperationsClient } from '../operations/client.ts';
import type { ApiRoute } from './sign-in.ts';
import type { AppProps } from '../app-props.ts';
import { signInAgainSession } from './sign-in-again.ts';
import { stepUpSession, type StepUpResult } from './step-up.ts';
import { sessionGeneration, type Session } from './token.ts';

export function useStepUps(
  props: AppProps,
  held: {
    readonly session: Session | null;
    readonly sessionRef: MutableRefObject<Session | null>;
    readonly setSession: (next: Session) => void;
  },
  client: OperationsClient,
  /** App's route to the API: this module holds no network primitive of its own. */
  route: ApiRoute,
) {
  const { session, sessionRef, setSession } = held;
  const heldFrom = (from: Session) => {
    const generation = sessionGeneration();
    const { renewable, ...rest } = from;
    return {
      from: from.sessionId,
      ...(renewable === true ? { renew: { businessKey: from.businessKey } } : {}),
      current: () => generation === sessionGeneration() && sessionRef.current === from,
      adopt: (sessionId: string, renewed: boolean) => {
        const next = renewed
          ? { ...rest, sessionId, renewable: true as const }
          : { ...rest, sessionId };
        props.sessions.set(next);
        sessionRef.current = next;
        setSession(next);
      },
    };
  };
  const signInFirst: StepUpResult = { ok: false, because: 'Sign in first.' };
  const stepUp = async (code: string): Promise<StepUpResult> =>
    session === null
      ? signInFirst
      : await stepUpSession({ code, client, route, ...heldFrom(session) });
  const signInAgain = async (password: string): Promise<StepUpResult> =>
    session === null
      ? signInFirst
      : await signInAgainSession({
          ...heldFrom(session),
          gotrueUrl: props.gotrueUrl,
          email: session.email,
          password,
          route,
          businessKey: session.businessKey,
        });
  return { stepUp, signInAgain };
}
