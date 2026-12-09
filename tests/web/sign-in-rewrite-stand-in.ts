// SPDX-License-Identifier: AGPL-3.0-only
//
// The stand-in API the rewrite race files share (`rewriteOnceSignedOut`): a
// jar of cookie ids, every request logged, and any request held until its gate
// opens. It answers as the API's `/end` route does: a named end deletes that
// session's cookie, and an end that names none deletes nothing. The page's
// steps are called as it calls them (`adoptToken`, then `cleanUp`), unmounted.

import { createHash } from 'node:crypto';
import { cleanUp, type Departure } from '../../apps/web/src/session/sign-in-cleanup.ts';
import { adoptToken, openSession, signOut } from '../../apps/web/src/session/sign-in.ts';
import { SESSION_HEADER } from '../../packages/core-wire/src/index.ts';

/** How the stand-in answers a token's first trade; any later trade is a rewrite and is issued. */
export type TradeAnswer = 'issued' | 'no-id' | 'fails';

let made = 0;
/** A token of the case's own: the page module keeps the cookie ids its cleanups ended. */
export const tokenFor = (who: string): string => `ops-astro-test-only-${who}-${++made}`;
/** The cookie id the stand-in names a token by, in the API's shape. */
export const idOf = (token: string): string =>
  createHash('sha256').update(token).digest('hex').slice(0, 32);

export interface Gate {
  readonly open: () => void;
  readonly wait: (signal?: AbortSignal | null) => Promise<void>;
}

export function gate(): Gate {
  const opened: (() => void)[] = [];
  let isOpen = false;
  return {
    open: () => {
      isOpen = true;
      for (const one of opened) one();
    },
    wait: async (signal) =>
      await new Promise<void>((done, fail) => {
        if (isOpen) done();
        else opened.push(done);
        signal?.addEventListener('abort', () => fail(new Error('no answer in time')));
      }),
  };
}

export const settle = async (turns = 6): Promise<void> => {
  if (turns === 0) return;
  await new Promise<void>((done) => {
    setTimeout(done, 0);
  });
  await settle(turns - 1);
};

/** The slow sign-out answered and landed, and what waited on it run. */
export const land = async (held: Gate, leaving: Promise<void>): Promise<void> => {
  held.open();
  await leaving;
  await settle();
};

/** What one request is, for the log and the holds: `trade`, `rewrite`, `end`, `account`, `abandon`. */
function keyOf(url: string, headers: Headers, traded: Set<string>): string {
  const token = headers.get('authorization')?.replace('Bearer ', '') ?? '';
  if (url.endsWith('/abandon')) return `abandon ${token}`;
  if (url.endsWith('/account/sessions/sign-out')) return `account ${headers.get(SESSION_HEADER)}`;
  if (url.endsWith('/end')) return `end ${headers.get(SESSION_HEADER) ?? 'none'}`;
  if (traded.has(token)) return `rewrite ${token}`;
  traded.add(token);
  return `trade ${token}`;
}

/** A stand-in API: a jar of cookie ids, every request logged, any one held until its gate opens. */
export function world(answers: Readonly<Record<string, TradeAnswer>> = {}) {
  const jar = new Set<string>();
  const log: string[] = [];
  const holds = new Map<string, Gate[]>();
  const traded = new Set<string>();
  const answer = (key: string): Response => {
    const [kind = '', named = ''] = key.split(' ');
    // As the API's `/end`: only the named session's cookie; an end naming none deletes nothing.
    if (kind === 'end' && named !== 'none') jar.delete(named);
    if (kind !== 'trade' && kind !== 'rewrite') return Response.json({ ok: true });
    const mode = kind === 'trade' ? (answers[named] ?? 'issued') : 'issued';
    if (mode === 'fails') return Response.json({}, { status: 503 });
    jar.add(idOf(named));
    return Response.json(mode === 'no-id' ? { ok: true } : { ok: true, session: idOf(named) });
  };
  const fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/token?')) {
      const { email } = JSON.parse(String(init?.body)) as { email: string };
      return Response.json({ access_token: email.split('@')[0] });
    }
    const key = keyOf(url, new Headers(init?.headers), traded);
    log.push(key);
    await holds.get(key)?.shift()?.wait(init?.signal);
    return answer(key);
  }) as unknown as typeof globalThis.fetch;
  const hold = (key: string): Gate => {
    const held = gate();
    holds.set(key, [...(holds.get(key) ?? []), held]);
    return held;
  };
  const sent = (key: string): number => log.filter((one) => one === key).length;
  return { jar, log, hold, route: { apiOrigin: '', fetch }, sent };
}

export type World = ReturnType<typeof world>;
/** The browser's sign-in: the password grant, then the cookie trade (`openSession`). */
export const signInAs = async (api: World, token: string) =>
  await openSession({
    ...api.route,
    gotrueUrl: 'http://identity.invalid',
    email: `${token}@example.test`,
    password: 'ops-astro-test-only-pw',
  });

/** An issued attempt let go while the sign-out is out, its account end held until that lands. */
export async function departDuringWait(how: Departure): Promise<{ api: World; b: string }> {
  const b = tokenFor('b');
  const api = world();
  const old = api.hold('end none');
  const account = api.hold(`account ${idOf(b)}`);
  const leaving = signOut(api.route);
  await adoptToken(api.route, b);
  cleanUp(api.route, {}, { token: b, key: 'alpha', sessionId: idOf(b) }, how);
  await settle();
  await land(old, leaving);
  account.open();
  await settle();
  return { api, b };
}
