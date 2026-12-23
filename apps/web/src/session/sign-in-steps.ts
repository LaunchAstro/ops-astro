// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in page's steps (#1999 D4): `credentials`, `granting` (the
// password grant), `checking` (the login's one business), `code` where the
// login has an authenticator app, and `opening` (the cookie, the person's
// first read and the face the session is drawn in). The person gives an
// email and a password; the server names the one business the login belongs to, after its factor and standing there, and the
// page never names one before it lands.
//
// **One attempt, one owner.** Each submit makes one attempt record, held in a
// ref and never in storage: its number, the email as submitted, and as they
// come its provider token, the business key and the cookie id. Every
// continuation writes what it was given into its own record first, then asks
// whether that record is still the one in hand; if not, it hands the record to
// cleanup and stops, so a late answer opens nothing and ends only its own
// attempt. One step runs at a time (`busy`): a second submit, or a second
// Continue while a code is being checked, does nothing.
//
// **Retiring** is the one way out short of landing: the attempt number moves
// on and the record is let go first, then what it left goes to cleanup
// (`sign-in-cleanup.ts`), then the page shows the credentials again. Cancel,
// `pagehide`, unmount and every refusal retire.
//
// **Every refusal reads the same.** A wrong password, an unknown email and
// a login the server will not open (in no business, in two, or refused by its
// business) all show GoTrue's words for a wrong password; the provider's own
// words are never shown.

import { useEffect, useRef, useState } from 'react';
import { isRefusal, isUnavailable, OperationsClient } from '../operations/client.ts';
import type { SessionPortal } from '../../../../packages/core-wire/src/index.ts';
import { cleanUp, type Departure } from './sign-in-cleanup.ts';
import { isPortal, isRecord } from './token.ts';
import {
  adoptToken,
  askBusiness,
  giveCode,
  NOT_SIGNED_IN,
  reportRefused,
  signIn,
  STEP_TIMING,
  type ApiRoute,
  type SignInResult,
} from './sign-in.ts';

export type StepName = 'credentials' | 'granting' | 'checking' | 'code' | 'opening';

/** What the page hands App on landing: the server's key and the email as submitted. */
export interface Landed {
  readonly businessKey: string;
  readonly email: string;
  readonly sessionId?: string;
  /** The face it lands in (`session.portal`): null for a teammate, else the client's portal. */
  readonly portal: SessionPortal | null;
  /** The API set a renewable cookie: the tab renews it while it is used. */
  readonly renewable?: true;
}

/** The attempt in hand. */
interface Attempt {
  readonly n: number;
  readonly email: string;
  token?: string | undefined;
  /**
   * The password grant's refresh token, for the one trade that asks to renew,
   * dropped once traded or once a code step has kept the session's own on the
   * server. Never shown, stored or sent anywhere else.
   */
  refreshToken?: string | undefined;
  key?: string;
  sessionId?: string;
}

export interface SignInView {
  readonly step: StepName;
  /** Why the credentials are asked again, under the password. */
  readonly because: string | null;
  /** What the code step says: a wrong code, or a check that could not be made. */
  readonly codeSaid: string | null;
  /** A code is being checked. */
  readonly checking: boolean;
}

export const EXPIRED = 'This sign-in took too long. Sign in again.';
export const UNAVAILABLE = 'Sign-in is not available right now. Try again in a minute.';
const TOO_MANY = 'Too many sign-in attempts. Wait a minute and try again.';
const NO_ANSWER = 'The sign-in service did not answer.';

/** The grant's refusal in the page's words: a credential refusal is the one message. */
function grantWords(refused: Extract<SignInResult, { ok: false }>): string {
  const status = refused.status;
  if (status === 400 || status === 401 || status === 403 || status === 422) return NOT_SIGNED_IN;
  return status === 429 ? TOO_MANY : NO_ANSWER;
}

const WORDS = { refused: NOT_SIGNED_IN, expired: EXPIRED, unavailable: UNAVAILABLE } as const;

const AT_CREDENTIALS: SignInView = {
  step: 'credentials',
  because: null,
  codeSaid: null,
  checking: false,
};

/** What an attempt holds that its cleanup ends. */
const leftBy = (mine: Attempt) => ({
  ...(mine.token === undefined ? {} : { token: mine.token }),
  ...(mine.key === undefined ? {} : { key: mine.key }),
  ...(mine.sessionId === undefined ? {} : { sessionId: mine.sessionId }),
});

/** `session.portal`'s answer: null for a teammate, the client's portal, or undefined for neither. */
function portalIn(value: unknown): SessionPortal | null | undefined {
  if (!isRecord(value) || value['ok'] !== true) return undefined;
  const portal = value['portal'];
  if (portal === null) return null;
  return isPortal(portal) ? portal : undefined;
}

/** `reading`'s answer, or `null` once the sign-in steps' answer time has passed first. */
async function inTime<T>(reading: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), STEP_TIMING.answerWithinMs);
  });
  try {
    return await Promise.race([reading, late]);
  } finally {
    clearTimeout(timer);
  }
}

// eslint-disable-next-line max-lines-per-function -- one attempt's steps share its refs
export function useSignInSteps(
  route: ApiRoute & { readonly gotrueUrl: string },
  land: (landed: Landed) => void,
) {
  const [view, setView] = useState<SignInView>(AT_CREDENTIALS);
  const attempt = useRef(0);
  const current = useRef<Attempt | null>(null);
  const busy = useRef(false);
  const at = useRef<StepName>('credentials');
  const kept = useRef({ route, land });
  kept.current = { route, land };

  const show = (next: SignInView): void => {
    at.current = next.step;
    setView(next);
  };

  /** Let the attempt in hand go: number first, then its cleanup, then the credentials. */
  const retire = (because: string | null, how: Departure = 'stays'): void => {
    attempt.current += 1;
    const left = current.current;
    current.current = null;
    busy.current = false;
    if (left !== null) cleanUp(kept.current.route, left, leftBy(left), how);
    show({ ...AT_CREDENTIALS, because });
  };

  /** True while `mine` is the attempt in hand; otherwise its cleanup takes what it now holds. */
  const still = (mine: Attempt): boolean => {
    if (attempt.current === mine.n && current.current === mine) return true;
    cleanUp(kept.current.route, mine, leftBy(mine), 'stays');
    return false;
  };

  useEffect(() => {
    const away = (): void => {
      if (current.current !== null) retire(null, 'leaves');
    };
    globalThis.addEventListener('pagehide', away);
    return () => {
      globalThis.removeEventListener('pagehide', away);
      away();
    };
    // Retiring reads refs only; the page's route and landing are read through `kept`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The cookie for the token, then the person in the business the server named. */
  const open = async (mine: Attempt, token: string, key: string): Promise<void> => {
    mine.key = key;
    show({ ...AT_CREDENTIALS, step: 'opening' });
    const { refreshToken } = mine;
    mine.refreshToken = undefined;
    const renew =
      refreshToken === undefined ? { businessKey: key } : { businessKey: key, refreshToken };
    const traded = await adoptToken(kept.current.route, token, renew);
    if (traded.answer === 'issued') mine.sessionId = traded.sessionId;
    if (!still(mine)) return;
    if (traded.answer !== 'issued') return retire(WORDS[traded.answer]);
    const client = new OperationsClient({
      origin: kept.current.route.apiOrigin,
      businessKey: key,
      signedIn: false,
      fetch: kept.current.route.fetch,
      sessionId: traded.sessionId,
    });
    const answer = await inTime(client.read('session.person', {}));
    if (!still(mine)) return;
    // Only an admitted read lands: any refusal, whatever its code, is not a sign-in.
    if (answer === null || isUnavailable(answer)) return retire(UNAVAILABLE);
    if (isRefusal(answer)) return retire(NOT_SIGNED_IN);
    // Then which face the session is drawn in, asked the same way: only an admitted answer of
    // its own shape lands, so a client's login is never drawn a teammate's frame by default.
    const face = await inTime(client.read<unknown>('session.portal', {}));
    if (!still(mine)) return;
    if (face === null || isUnavailable(face)) return retire(UNAVAILABLE);
    if (isRefusal(face)) return retire(NOT_SIGNED_IN);
    const portal = 'value' in face ? portalIn(face.value) : undefined;
    if (portal === undefined) return retire(UNAVAILABLE);
    // Ownership passes to App here, once: nothing of this attempt is cleaned up after.
    current.current = null;
    busy.current = false;
    mine.token = undefined;
    const renewing = traded.renewable ? { renewable: true as const } : {};
    const landed = { businessKey: key, email: mine.email, sessionId: traded.sessionId, portal };
    kept.current.land({ ...landed, ...renewing });
  };

  /** The login's one business; `recheck` once a code was accepted, when `code` is a refusal. */
  const find = async (mine: Attempt, token: string, recheck: boolean): Promise<void> => {
    show({ ...AT_CREDENTIALS, step: 'checking' });
    const found = await askBusiness(kept.current.route, token);
    if (!still(mine)) return;
    if (found.answer === 'business') return await open(mine, token, found.key);
    if (found.answer === 'code' && !recheck) {
      busy.current = false;
      return show({ ...AT_CREDENTIALS, step: 'code' });
    }
    return retire(WORDS[found.answer === 'code' ? 'refused' : found.answer]);
  };

  /** A submit from the credentials step: the email as typed now, the password for the grant only. */
  const submit = (email: string, password: string): void => {
    if (busy.current || current.current !== null) return;
    busy.current = true;
    const mine: Attempt = { n: ++attempt.current, email };
    current.current = mine;
    show({ ...AT_CREDENTIALS, step: 'granting' });
    void (async () => {
      const via = kept.current.route;
      const granted = await signIn({
        gotrueUrl: via.gotrueUrl,
        email,
        password,
        fetch: via.fetch,
        withRefreshToken: true,
      });
      if (granted.ok) {
        mine.token = granted.token;
        mine.refreshToken = granted.refreshToken;
      }
      // Told even for an attempt the page has let go: the password was still refused.
      reportRefused(via, email, granted);
      if (!still(mine)) return;
      if (!granted.ok) return retire(grantWords(granted));
      await find(mine, granted.token, false);
    })();
  };

  /** Continue on the code step: one check at a time, held until the step ends one way or another. */
  const check = (code: string): void => {
    const mine = current.current;
    const token = mine?.token;
    if (busy.current || at.current !== 'code' || mine === null || token === undefined) return;
    busy.current = true;
    show({ ...AT_CREDENTIALS, step: 'code', checking: true });
    void (async () => {
      const given = await giveCode(kept.current.route, token, code);
      // The same provider session, upgraded: from here it is ended by this token, and the
      // server keeps its refresh token for the trade, so the grant's is dropped.
      if (given.answer === 'token') {
        mine.token = given.token;
        mine.refreshToken = undefined;
      }
      if (!still(mine)) return;
      if (given.answer === 'token') return await find(mine, given.token, true);
      if (given.answer === 'wrong' || given.answer === 'unavailable') {
        busy.current = false;
        const codeSaid = given.answer === 'wrong' ? given.because : UNAVAILABLE;
        return show({ ...AT_CREDENTIALS, step: 'code', codeSaid });
      }
      return retire(WORDS[given.answer]);
    })();
  };

  const cancel = (): void => {
    retire(null, 'cancels');
  };

  return { view, submit, check, cancel };
}
