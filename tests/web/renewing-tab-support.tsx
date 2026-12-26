// SPDX-License-Identifier: AGPL-3.0-only
//
// A stand-in API that renews a sign-in as the server does: the trade that
// asks to renew answers a renewable session with its token's end and its
// idle end, and the renewal records the input the page reports, ends the
// session once 8 hours pass with none, and answers the new ends. As the
// server, it refuses input reported as older than the idle limit
// `COMMAND_BODY_INVALID` before it looks at the session, and it refuses a
// session it ended at the idle end `AUTH_SESSION_IDLE`, then and after, and
// one ended any other way `AUTH_SESSION_EXPIRED`, also once it is past its
// idle time, as the server does. With `removed` the person's membership is
// gone: a renewal is refused 403 `AUTH_NO_MEMBERSHIP`. A business
// call made with a token past its end is refused `AUTH_SESSION_EXPIRED`, as
// the door refuses it, and the session goes on. Everything else goes to the
// session-end harness's stand-in, whose business calls are refused once the
// session has ended. Times are the page's clock (faked by
// the cases), in whole seconds as the API answers them.

import { act } from 'react';
import { vi } from 'vitest';
import { json } from './perspective-support.tsx';
import { settle } from './mp-2-1-support.tsx';
import { MIA, server } from './session-end-support.tsx';
import { sessionIdFor } from './sign-in-stand-in.ts';

/** The provider's refresh token in the password grant's answer: never kept by the page. */
export const REFRESH_CANARY = 'refresh-token-canary-r0';
export const SESSION_ID = sessionIdFor('renewing-session');
export const IDLE_SECONDS = 8 * 60 * 60;
const TOKEN_SECONDS = 60 * 60;

/** Mia signed in to alpha on a renewable cookie, as the tab keeps her before a reload. */
export const renewingMia = {
  'ops-astro.session': JSON.stringify({ ...MIA, sessionId: SESSION_ID, renewable: true }),
};

const seconds = (): number => Math.floor(Date.now() / 1000);

export interface Sent {
  readonly to: string;
  readonly body: Record<string, unknown>;
}

type Options = { readonly renews?: boolean; readonly code?: boolean };
type Inner = ReturnType<typeof server>;
interface State {
  activeAt: number;
  /** When the token the tab holds runs out. */
  tokenEndsAt: number;
  ended: boolean;
  /** The session ended at its idle end, as the server keeps it. */
  endedIdle: boolean;
  /** The person's membership of this business was removed. */
  removed: boolean;
  down: boolean;
  coded: boolean;
}

const refusedAs = (code: string, status = 401): Response =>
  json({ refused: true, code, names: [], fixes: [] }, status);
const expired = (): Response => refusedAs('AUTH_SESSION_EXPIRED');
/** A new token handed to the tab: its end and the idle end. */
function endsOf(state: State) {
  state.tokenEndsAt = seconds() + TOKEN_SECONDS;
  return { expiresAt: state.tokenEndsAt, idleEndsAt: state.activeAt + IDLE_SECONDS };
}

/** The renewal as the server judges it: ended once idle, the input recorded, the new ends. */
function renewal(state: State, inner: Inner, body: Record<string, unknown>): Response {
  if (state.down) return json({ refused: true, code: 'AUTH_PROVIDER_UNAVAILABLE' }, 503);
  const ago = body['inputSecondsAgo'];
  if (ago !== undefined && !(Number.isSafeInteger(ago) && Number(ago) <= IDLE_SECONDS)) {
    return json({ refused: true, code: 'COMMAND_BODY_INVALID', names: [], fixes: [] }, 400);
  }
  if (state.removed) return refusedAs('AUTH_NO_MEMBERSHIP', 403);
  if (state.endedIdle) return refusedAs('AUTH_SESSION_IDLE');
  if (state.ended) return expired();
  if (seconds() >= state.activeAt + IDLE_SECONDS) {
    state.ended = true;
    state.endedIdle = true;
    inner.end();
    return refusedAs('AUTH_SESSION_IDLE');
  }
  if (typeof ago === 'number') state.activeAt = Math.max(state.activeAt, seconds() - ago);
  return json({ ok: true, ...endsOf(state) });
}

/** The sign-in's own calls: the grant with its refresh token, the code step and the trade. */
async function signingIn(
  to: string,
  init: RequestInit | undefined,
  body: Record<string, unknown>,
  context: { readonly state: State; readonly inner: Inner; readonly options: Options },
): Promise<Response | undefined> {
  const { state, inner, options } = context;
  if (to.endsWith('/token?grant_type=password')) {
    await inner.fetch(to, init);
    state.ended = false;
    state.endedIdle = false;
    state.activeAt = seconds();
    return json({ access_token: 'fresh-token', refresh_token: REFRESH_CANARY, expires_in: 3600 });
  }
  if (options.code === true && to.endsWith('/api/session/business') && !state.coded) {
    return json({ answer: 'code' });
  }
  if (to.endsWith('/api/session/factor')) {
    state.coded = true;
    return json({ accessToken: 'coded-token' });
  }
  if (to !== '/api/session') return undefined;
  if (body['renewable'] !== true || options.renews === false) {
    return json({ ok: true, session: SESSION_ID });
  }
  return json({ ok: true, session: SESSION_ID, renewable: true, ...endsOf(state) });
}

/** The renewing stand-in; `renews: false` is a server with no renewal key. */
export function renewingServer(options: Options = {}) {
  const inner = server();
  const sent: Sent[] = [];
  const state: State = {
    activeAt: seconds(),
    tokenEndsAt: seconds() + TOKEN_SECONDS,
    ended: false,
    endedIdle: false,
    removed: false,
    down: false,
    coded: false,
  };
  const answer = async (to: string, init: RequestInit | undefined): Promise<Response> => {
    const raw = typeof init?.body === 'string' ? init.body : '{}';
    const body = JSON.parse(raw === '' ? '{}' : raw) as Record<string, unknown>;
    sent.push({ to, body });
    const signed = await signingIn(to, init, body, { state, inner, options });
    if (signed !== undefined) return signed;
    if (to.endsWith('/account/sessions/renew/end')) return json({ ok: true });
    if (to.endsWith('/account/sessions/sign-out')) return json({ ok: true });
    if (to.endsWith('/account/sessions/renew')) return renewal(state, inner, body);
    if (to.startsWith('/api/b/') && !state.ended && seconds() >= state.tokenEndsAt) {
      return expired();
    }
    return await inner.fetch(to, init);
  };
  const fetch: typeof globalThis.fetch = (url, init) => answer(String(url), init);
  const renewals = (): readonly Sent[] =>
    sent.filter((one) => one.to.endsWith('/account/sessions/renew'));
  const { businessOf, requests, end } = inner;
  return { fetch, businessOf, requests, end, sent, state, renewals };
}

/** The page's clock and timers moved on by `ms`, with React's work settled. */
export async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** The idle warning on the page, if it is showing. */
export const warning = (host: HTMLElement): HTMLElement | null =>
  host.querySelector<HTMLElement>('[data-idle-warning]');

/** The person's input: a key or the mouse, as the page hears it. */
export async function input(kind: 'keydown' | 'mousemove'): Promise<void> {
  await act(() => {
    const event =
      kind === 'keydown'
        ? new KeyboardEvent('keydown', { key: 'a', bubbles: true })
        : new MouseEvent('mousemove', { bubbles: true });
    document.body.dispatchEvent(event);
  });
}
