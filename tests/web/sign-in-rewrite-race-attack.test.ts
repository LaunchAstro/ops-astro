// SPDX-License-Identifier: AGPL-3.0-only
//
// Race attack on the rewrite after a slow sign-out (`rewriteOnceSignedOut`).
// A sign-out still in flight that names no session clears whatever cookie it
// finds when it lands, so the sign-in after it writes its session again. Each
// case holds a stand-in API's answers in one order and checks one promise: a
// person who signed out stays out, a cookie the cleanup ended is not written
// back, the last sign-in keeps its cookie, a sign-out waits for its own
// session's rewrite only, and nothing is written after a newer say or after
// the page has let the attempt go. The page's steps are called as it calls
// them (`adoptToken`, then `cleanUp`), unmounted. `it.fails` marks open
// defects, older than this file and low, ticketed as #2834.

import { createHash } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { cleanUp, type Departure } from '../../apps/web/src/session/sign-in-cleanup.ts';
import {
  adoptToken,
  openSession,
  signOut,
  STEP_TIMING,
} from '../../apps/web/src/session/sign-in.ts';
import { SESSION_HEADER } from '../../packages/core-wire/src/index.ts';

/** How the stand-in answers a token's first trade; any later trade is a rewrite and is issued. */
type TradeAnswer = 'issued' | 'no-id' | 'fails';

const ANSWER_WITHIN = STEP_TIMING.answerWithinMs;
afterEach(() => {
  STEP_TIMING.answerWithinMs = ANSWER_WITHIN;
});
let made = 0;
/** A token of the case's own: the page module keeps the cookie ids its cleanups ended. */
const tokenFor = (who: string): string => `ops-astro-test-only-${who}-${++made}`;
/** The cookie id the stand-in names a token by, in the API's shape. */
const idOf = (token: string): string =>
  createHash('sha256').update(token).digest('hex').slice(0, 32);

interface Gate {
  readonly open: () => void;
  readonly wait: (signal?: AbortSignal | null) => Promise<void>;
}

function gate(): Gate {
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

const settle = async (turns = 6): Promise<void> => {
  if (turns === 0) return;
  await new Promise<void>((done) => {
    setTimeout(done, 0);
  });
  await settle(turns - 1);
};

/** The slow sign-out answered and landed, and what waited on it run. */
const land = async (held: Gate, leaving: Promise<void>): Promise<void> => {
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
function world(answers: Readonly<Record<string, TradeAnswer>> = {}) {
  const jar = new Set<string>();
  const log: string[] = [];
  const holds = new Map<string, Gate[]>();
  const traded = new Set<string>();
  const answer = (key: string): Response => {
    const [kind = '', named = ''] = key.split(' ');
    if (kind === 'end' && named === 'none') jar.clear();
    else if (kind === 'end') jar.delete(named);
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

type World = ReturnType<typeof world>;
/** The browser's sign-in: the password grant, then the cookie trade (`openSession`). */
const signInAs = async (api: World, token: string) =>
  await openSession({
    ...api.route,
    gotrueUrl: 'http://identity.invalid',
    email: `${token}@example.test`,
    password: 'ops-astro-test-only-pw',
  });

it.each(['issued', 'no-id'] as const)(
  'the last sign-in keeps its cookie after two slow sign-outs land (trade %s)',
  async (mode) => {
    const b = tokenFor('b');
    const api = world({ [b]: mode });
    const ends = [api.hold('end none'), api.hold('end none')];
    const leaving = [signOut(api.route), signOut(api.route)];
    expect((await signInAs(api, b)).ok).toBe(true);
    ends[0]?.open();
    await leaving[0];
    await settle();
    expect(api.sent(`rewrite ${b}`), 'it waits for both sign-outs').toBe(0);
    ends[1]?.open();
    await Promise.all(leaving);
    await settle();
    expect([...api.jar]).toEqual([idOf(b)]);
    expect(api.sent(`rewrite ${b}`)).toBe(1);
  },
);

it('a newer sign-in during the wait is the only one written again', async () => {
  const [a, b] = [tokenFor('a'), tokenFor('b')];
  const api = world();
  const old = api.hold('end none');
  const leaving = signOut(api.route);
  await adoptToken(api.route, a);
  await adoptToken(api.route, b);
  await land(old, leaving);
  expect(api.sent(`rewrite ${a}`)).toBe(0);
  expect([...api.jar]).toEqual([idOf(b)]);
});

it('a sign-out of the session waits for its own rewrite in flight and for no other session’s', async () => {
  const b = tokenFor('b');
  const other = idOf(tokenFor('other'));
  const api = world();
  const old = api.hold('end none');
  const rewrite = api.hold(`rewrite ${b}`);
  const leaving = signOut(api.route);
  await adoptToken(api.route, b);
  await land(old, leaving);
  expect(api.sent(`rewrite ${b}`)).toBe(1);
  await signOut({ ...api.route, sessionId: other });
  expect(api.sent(`end ${other}`), 'another session’s end goes at once').toBe(1);
  const out = signOut({ ...api.route, sessionId: idOf(b) });
  await settle();
  expect(api.sent(`end ${idOf(b)}`), 'its own end waits for the rewrite').toBe(0);
  rewrite.open();
  await out;
  expect(api.jar.has(idOf(b)), 'the person who signed out stays out').toBe(false);
});

it('a rewrite that never answers holds its own sign-out only until its time limit', async () => {
  STEP_TIMING.answerWithinMs = 200;
  const b = tokenFor('b');
  const api = world();
  const old = api.hold('end none');
  api.hold(`rewrite ${b}`);
  const leaving = signOut(api.route);
  await adoptToken(api.route, b);
  await land(old, leaving);
  expect(api.sent(`rewrite ${b}`)).toBe(1);
  const started = Date.now();
  await signOut({ ...api.route, sessionId: idOf(b) });
  expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  expect(api.log.at(-1)).toBe(`end ${idOf(b)}`);
  expect(api.jar.has(idOf(b))).toBe(false);
});

it.fails.each(['issued', 'no-id'] as const)(
  'a sign-out naming no session is not undone by a rewrite already in flight (trade %s)',
  async (mode) => {
    const b = tokenFor('b');
    const api = world({ [b]: mode });
    const old = api.hold('end none');
    const rewrite = api.hold(`rewrite ${b}`);
    const leaving = signOut(api.route);
    await signInAs(api, b);
    await land(old, leaving);
    const out = signOut(api.route);
    await settle();
    rewrite.open();
    await out;
    await settle();
    expect([...api.jar], 'the person who signed out stays out').toEqual([]);
  },
);

it('a trade whose id arrives after Cancel is ended, and no rewrite sets it again', async () => {
  const b = tokenFor('b');
  const api = world();
  const old = api.hold('end none');
  const trade = api.hold(`trade ${b}`);
  const attempt = {};
  const leaving = signOut(api.route);
  const adopting = adoptToken(api.route, b);
  await settle();
  cleanUp(api.route, attempt, { token: b, key: 'alpha' }, 'cancels');
  trade.open();
  const traded = await adopting;
  expect(traded).toEqual({ answer: 'issued', sessionId: idOf(b) });
  cleanUp(api.route, attempt, { sessionId: idOf(b) }, 'stays');
  await settle();
  await land(old, leaving);
  expect(api.sent(`rewrite ${b}`)).toBe(0);
  expect(api.jar.has(idOf(b))).toBe(false);
});

it.each([
  { mode: 'fails', how: 'fails' },
  { mode: 'no-id', how: 'names no id' },
] as const)(
  'a trade that $how leaves no cookie once the attempt is retired and the slow sign-out lands',
  async ({ mode }) => {
    const b = tokenFor('b');
    const api = world({ [b]: mode });
    const old = api.hold('end none');
    const leaving = signOut(api.route);
    expect((await adoptToken(api.route, b)).answer).toBe('unavailable');
    // The page retires the attempt with its token: the cleanup abandons it.
    cleanUp(api.route, {}, { token: b, key: 'alpha' }, 'stays');
    await settle();
    expect(api.sent(`abandon ${b}`)).toBe(1);
    await land(old, leaving);
    expect([...api.jar], 'no cookie the page cannot name or end').toEqual([]);
  },
);

/** An issued attempt let go while the sign-out is out, its account end held until that lands. */
async function departDuringWait(how: Departure): Promise<{ api: World; b: string }> {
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

it.each(['cancels', 'leaves'] as const)(
  'the attempt’s cookie is ended when the person %s during the wait',
  async (how) => {
    const { api, b } = await departDuringWait(how);
    expect(api.jar.has(idOf(b))).toBe(false);
    expect(api.log.lastIndexOf(`end ${idOf(b)}`)).toBeGreaterThan(
      api.log.lastIndexOf(`rewrite ${b}`),
    );
  },
);

it('a page that goes away during the wait sends no rewrite', async () => {
  const { api, b } = await departDuringWait('leaves');
  expect(api.sent(`rewrite ${b}`)).toBe(0);
});

it.fails('a Cancel during the wait sends no rewrite', async () => {
  const { api, b } = await departDuringWait('cancels');
  expect(api.sent(`rewrite ${b}`)).toBe(0);
});
