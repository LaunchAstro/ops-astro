// SPDX-License-Identifier: AGPL-3.0-only
//
// Race attack on a Cancel, a refusal or the page going against the rewrite
// after a slow sign-out: the stand-in of `sign-in-rewrite-race-attack.test.ts`, plus a 503 on
// cue, and a rewrite told from a trade by `keepalive: false` (one token traded twice is two
// trades). Each case holds the answers in one order and checks one of that file's promises.

import { createHash } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import {
  CLEANUP_TIMING,
  cleanUp,
  type Departure,
} from '../../apps/web/src/session/sign-in-cleanup.ts';
import { adoptToken, signOut, STEP_TIMING } from '../../apps/web/src/session/sign-in.ts';
import { SESSION_HEADER } from '../../packages/core-wire/src/index.ts';

const ANSWER_WITHIN = STEP_TIMING.answerWithinMs;
const RETRY_AFTER = CLEANUP_TIMING.retryAfterMs;
afterEach(() => {
  STEP_TIMING.answerWithinMs = ANSWER_WITHIN;
  CLEANUP_TIMING.retryAfterMs = RETRY_AFTER;
});
let made = 0;
const tokenFor = (who: string): string => `ops-astro-test-only-cancel-${who}-${++made}`;
const idOf = (token: string): string =>
  createHash('sha256').update(token).digest('hex').slice(0, 32);
function gate() {
  const opened: (() => void)[] = [];
  let isOpen = false;
  return {
    open: () => {
      isOpen = true;
      for (const one of opened) one();
    },
    wait: async (signal?: AbortSignal | null) =>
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
/** Turns pass until `done` holds, for answers paced by timers; bounded. */
const until = async (done: () => boolean, by = Date.now() + 3_000): Promise<void> => {
  if (done() || Date.now() > by) return await settle();
  await settle(1);
  await until(done, by);
};
function keyOf(url: string, init: RequestInit | undefined): string {
  const headers = new Headers(init?.headers);
  const token = headers.get('authorization')?.replace('Bearer ', '') ?? '';
  if (url.endsWith('/abandon')) return `abandon ${token}`;
  if (url.endsWith('/account/sessions/sign-out')) return `account ${headers.get(SESSION_HEADER)}`;
  if (url.endsWith('/end')) return `end ${headers.get(SESSION_HEADER) ?? 'none'}`;
  return init?.keepalive === false ? `rewrite ${token}` : `trade ${token}`;
}
/** A stand-in API: a jar of cookie ids, every request logged, any one held or failed on cue. */
function world() {
  const jar = new Set<string>();
  const log: string[] = [];
  const holds = new Map<string, ReturnType<typeof gate>[]>();
  const failing = new Map<string, number>();
  const answer = (key: string): Response => {
    const fails = failing.get(key) ?? 0;
    failing.set(key, fails - 1);
    if (fails > 0) return Response.json({}, { status: 503 });
    const [kind = '', named = ''] = key.split(' ');
    if (kind === 'end' && named !== 'none') jar.delete(named);
    if (kind !== 'trade' && kind !== 'rewrite') return Response.json({ ok: true });
    jar.add(idOf(named));
    return Response.json({ ok: true, session: idOf(named) });
  };
  const fetch = (async (input: string, init?: RequestInit) => {
    const key = keyOf(String(input), init);
    log.push(key);
    await holds.get(key)?.shift()?.wait(init?.signal);
    return answer(key);
  }) as unknown as typeof globalThis.fetch;
  const hold = (key: string) => {
    const held = gate();
    holds.set(key, [...(holds.get(key) ?? []), held]);
    return held;
  };
  const fail = (key: string, times: number): void => void failing.set(key, times);
  const sent = (key: string): number => log.filter((one) => one === key).length;
  return { jar, log, hold, fail, route: { apiOrigin: '', fetch }, sent };
}
type World = ReturnType<typeof world>;
/** A sign-out naming no session, its answer held until `land`. */
const slowSignOut = (api: World) => ({ held: api.hold('end none'), leaving: signOut(api.route) });
const land = async (out: ReturnType<typeof slowSignOut>): Promise<void> => {
  out.held.open();
  await out.leaving;
  await settle();
};
const left = (token: string) => ({ token, key: 'alpha', sessionId: idOf(token) });
const ACCOUNT_ANSWERS = [
  'answered',
  'answered 503 until dropped',
  'not answered until dropped',
] as const;
type AccountAnswer = (typeof ACCOUNT_ANSWERS)[number];

/** Cancel during the wait with a rewrite due; the account end is held past the landing, then answered as `account`. */
async function cancelDuringWait(account: AccountAnswer): Promise<{ api: World; b: string }> {
  CLEANUP_TIMING.retryAfterMs = [5, 5, 5];
  const b = tokenFor('b');
  const api = world();
  const out = slowSignOut(api);
  const first = api.hold(`account ${idOf(b)}`);
  if (account === 'answered 503 until dropped') api.fail(`account ${idOf(b)}`, 4);
  if (account === 'not answered until dropped') {
    STEP_TIMING.answerWithinMs = 150;
    for (const _ of [1, 2, 3]) api.hold(`account ${idOf(b)}`);
  }
  await adoptToken(api.route, b);
  cleanUp(api.route, {}, left(b), 'cancels');
  await settle();
  await land(out);
  if (account !== 'not answered until dropped') first.open();
  await until(() => api.sent(`end ${idOf(b)}`) > 0);
  return { api, b };
}
it.each(ACCOUNT_ANSWERS)(
  'a Cancel during the wait writes nothing back, and the cookie is ended once the account end %s',
  async (account) => {
    const { api, b } = await cancelDuringWait(account);
    expect(api.sent(`rewrite ${b}`)).toBe(0);
    expect(api.sent(`account ${idOf(b)}`)).toBe(account === 'answered' ? 1 : 4);
    expect(api.jar.has(idOf(b))).toBe(false);
  },
);

it.each(['answers', 'never answers'] as const)(
  'a Cancel after the rewrite was sent ends the cookie only after that rewrite, which %s',
  async (rewriteDoes) => {
    STEP_TIMING.answerWithinMs = 150;
    const b = tokenFor('b');
    const api = world();
    const out = slowSignOut(api);
    const rewrite = api.hold(`rewrite ${b}`);
    await adoptToken(api.route, b);
    await land(out);
    expect(api.sent(`rewrite ${b}`)).toBe(1);
    cleanUp(api.route, {}, left(b), 'cancels');
    await settle();
    expect(api.sent(`end ${idOf(b)}`), 'the cookie end waits for the rewrite').toBe(0);
    if (rewriteDoes === 'answers') rewrite.open();
    await until(() => api.sent(`end ${idOf(b)}`) > 0);
    expect(api.log.indexOf(`end ${idOf(b)}`)).toBeGreaterThan(api.log.indexOf(`rewrite ${b}`));
    expect(api.jar.has(idOf(b))).toBe(false);
  },
);

const LANDINGS = [
  'before the trade answers',
  'after the trade answers',
  'after the late call names the id',
] as const;
type Landing = (typeof LANDINGS)[number];
const ORDERS = (['cancels', 'stays'] as const).flatMap((how) =>
  LANDINGS.map((landing) => ({ how, landing })),
);

/** The attempt let go with its token only while its trade is out; the page's late `stays` names the id. */
async function letGoBeforeTrade(how: Departure, landing: Landing) {
  const b = tokenFor('b');
  const api = world();
  const out = slowSignOut(api);
  const trade = api.hold(`trade ${b}`);
  const attempt = {};
  const adopting = adoptToken(api.route, b);
  await settle();
  cleanUp(api.route, attempt, { token: b, key: 'alpha' }, how);
  if (landing === 'before the trade answers') await land(out);
  trade.open();
  expect((await adopting).answer).toBe('issued');
  if (landing === 'after the trade answers') await land(out);
  cleanUp(api.route, attempt, left(b), 'stays');
  await settle();
  if (landing === 'after the late call names the id') await land(out);
  await settle();
  return { api, b };
}

it.each(ORDERS)(
  'an attempt that $how before its trade answers is never written back, the sign-out landing $landing',
  async ({ how, landing }) => {
    const { api, b } = await letGoBeforeTrade(how, landing);
    expect(api.sent(`rewrite ${b}`)).toBe(0);
    expect(api.jar.has(idOf(b))).toBe(false);
  },
);

it.each([
  { when: 'during', rewrites: 1 },
  { when: 'after', rewrites: 0 },
])(
  'a sign-in $when the wait after a Cancel keeps its own cookie, and only its own',
  async ({ when, rewrites }) => {
    const [b, c] = [tokenFor('b'), tokenFor('c')];
    const api = world();
    const out = slowSignOut(api);
    const account = api.hold(`account ${idOf(b)}`);
    await adoptToken(api.route, b);
    cleanUp(api.route, {}, left(b), 'cancels');
    if (when === 'during') await adoptToken(api.route, c);
    await land(out);
    if (when === 'after') await adoptToken(api.route, c);
    account.open();
    await until(() => api.sent(`end ${idOf(b)}`) > 0);
    expect(api.sent(`rewrite ${b}`)).toBe(0);
    expect(api.sent(`rewrite ${c}`)).toBe(rewrites);
    expect([...api.jar]).toEqual([idOf(c)]);
  },
);

it.each(
  (['naming the session', 'naming none'] as const).flatMap((naming) =>
    (['before', 'after'] as const).map((when) => ({ naming, when })),
  ),
)(
  'a sign-out $naming racing a Cancel $when the slow sign-out lands leaves the person signed out',
  async ({ naming, when }) => {
    const b = tokenFor('b');
    const api = world();
    const out = slowSignOut(api);
    const account = api.hold(`account ${idOf(b)}`);
    await adoptToken(api.route, b);
    cleanUp(api.route, {}, left(b), 'cancels');
    const racing = () =>
      signOut({ ...api.route, ...(naming === 'naming the session' ? { sessionId: idOf(b) } : {}) });
    if (when === 'before') await Promise.all([racing(), land(out)]);
    else await land(out).then(racing);
    account.open();
    await until(() => api.sent(`end ${idOf(b)}`) > 0);
    expect(api.sent(`rewrite ${b}`)).toBe(0);
    expect(api.jar.has(idOf(b))).toBe(false);
  },
);

it('a Cancel between two slow sign-outs landing sends no rewrite', async () => {
  const b = tokenFor('b');
  const api = world();
  const [first, second] = [slowSignOut(api), slowSignOut(api)];
  const account = api.hold(`account ${idOf(b)}`);
  await adoptToken(api.route, b);
  await land(first);
  cleanUp(api.route, {}, left(b), 'cancels');
  await settle();
  await land(second);
  account.open();
  await until(() => api.sent(`end ${idOf(b)}`) > 0);
  expect(api.sent(`rewrite ${b}`)).toBe(0);
});

it('a page going after a Cancel ends the cookie at once, and nothing writes it back', async () => {
  const b = tokenFor('b');
  const api = world();
  const out = slowSignOut(api);
  const account = api.hold(`account ${idOf(b)}`);
  const attempt = {};
  await adoptToken(api.route, b);
  cleanUp(api.route, attempt, left(b), 'cancels');
  cleanUp(api.route, attempt, {}, 'leaves');
  await settle();
  expect(api.sent(`end ${idOf(b)}`), 'the cookie end no longer waits').toBe(1);
  await land(out);
  account.open();
  await settle();
  expect(api.sent(`rewrite ${b}`)).toBe(0);
  expect(api.jar.has(idOf(b))).toBe(false);
});

it('the same token adopted twice during the wait is written again by neither once the attempt is let go', async () => {
  const b = tokenFor('b');
  const api = world();
  const out = slowSignOut(api);
  const account = api.hold(`account ${idOf(b)}`);
  await adoptToken(api.route, b);
  await adoptToken(api.route, b);
  expect(api.sent(`trade ${b}`)).toBe(2);
  cleanUp(api.route, {}, left(b), 'cancels');
  await land(out);
  account.open();
  await until(() => api.sent(`end ${idOf(b)}`) > 0);
  expect(api.sent(`rewrite ${b}`)).toBe(0);
});
