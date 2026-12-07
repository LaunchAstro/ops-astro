// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 3: a hosted deployment's live routes, as a fake `fetch` for one
// business's tab. The SSE join is the hosted function's bare 404; the mint
// (`POST live/realtime`) answers as PR 2's route does: each admitted page topic
// and the channel topics that serve it, the pages refused, and a token for
// exactly those channel topics, for 300 s. What a page may read is the case's
// to change (`refuse`), as a revoked grant changes the API's answer; `off`
// answers the mint a bare 404 (no signing key), `down` fails it as a network
// would. Anything else goes to `rest`, the page's own reads.

import { vi } from 'vitest';
import { hubOf, type LiveChange, type LiveHub } from '../../apps/web/src/data/live.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { tokenOf } from './fake-realtime.ts';

export const REALTIME_URL = 'wss://realtime.test/realtime/v1';
export const PUBLISHABLE = 'publishable-test-key';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const bare404 = (): Response => new Response('Not Found', { status: 404 });

export interface HostedLive {
  readonly fetch: typeof globalThis.fetch;
  /** The page topics each mint asked for, in order. */
  readonly mints: (readonly string[])[];
  /** Every token minted, newest last. */
  readonly tokens: string[];
  /** The channel topic for a page's own topic: `live:<business>:<name>`. */
  channel(name: string): string;
  /** Stop admitting `page`: the next mint names it refused. */
  refuse(page: string): void;
  /** Answer the mint a bare 404 while set. */
  off: boolean;
  /** Fail the mint as an unreachable API while set. */
  down: boolean;
  /** Refuse the whole mint (the session's own refusal) while set. */
  ended: boolean;
  /** Answer the mint this many ms late while set. */
  slow: number;
  /** Extra channel topics the board is served by (a party, a conversation). */
  readonly boardAlso: string[];
}

export interface HostedOptions {
  readonly businessKey: string;
  readonly businessId: string;
  readonly personId: string;
  /** The page's own reads; undefined is an unrouted request. */
  readonly rest?: (
    url: string,
    init?: RequestInit,
  ) => Promise<Response | undefined> | Response | undefined;
  /** Channel topics a tampered mint adds to the board's list (another business's). */
  readonly tampered?: readonly string[];
}

/** The channel topics PR 2's route serves `page` with. */
function servedBy(hosted: HostedLive, page: string, personId: string): string[] {
  if (page === 'board') {
    return [
      hosted.channel('board'),
      ...hosted.boardAlso,
      hosted.channel(`person:${personId}`),
      hosted.channel('settings'),
    ];
  }
  if (page.startsWith('task:')) return [hosted.channel(page), hosted.channel('settings')];
  return [hosted.channel(page)];
}

// eslint-disable-next-line max-lines-per-function -- one deployment's live routes
export function hostedLive(options: HostedOptions): HostedLive {
  const refused = new Set<string>();
  const base = `/api/b/${encodeURIComponent(options.businessKey)}/live`;
  const hosted: HostedLive = {
    fetch: undefined as unknown as typeof globalThis.fetch,
    mints: [],
    tokens: [],
    channel: (name) => `live:${options.businessId}:${name}`,
    refuse: (page) => {
      refused.add(page);
    },
    off: false,
    down: false,
    ended: false,
    slow: 0,
    boardAlso: [],
  };

  const mint = (init?: RequestInit): Response => {
    const { topics } = JSON.parse(String(init?.body ?? '{}')) as { topics: string[] };
    hosted.mints.push(topics);
    if (hosted.ended) {
      return json({ refused: true, code: 'NOT_FOUND', names: [], fixes: ['Sign in again.'] }, 404);
    }
    const served = topics.filter((page) => !refused.has(page));
    if (served.length === 0) {
      return json({ refused: true, code: 'NOT_FOUND', names: [], fixes: ['Check the page.'] }, 404);
    }
    const pages = Object.fromEntries(
      served.map((page) => [
        page,
        [
          ...servedBy(hosted, page, options.personId),
          ...(page === 'board' ? (options.tampered ?? []) : []),
        ],
      ]),
    );
    const listed = [...new Set(Object.values(pages).flat())];
    const exp = Math.floor(Date.now() / 1000) + 300;
    const token = tokenOf({
      iss: 'ops-astro-live',
      aud: 'ops-live',
      exp,
      ops_live: { b: options.businessId, t: listed },
    });
    hosted.tokens.push(token);
    return json({
      token,
      exp,
      url: REALTIME_URL,
      apiKey: PUBLISHABLE,
      topics: pages,
      refused: topics.filter((page) => refused.has(page)),
    });
  };

  const route = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.startsWith(`${base}?`)) return bare404();
    if (url === `${base}/realtime`) {
      if (hosted.down) throw new TypeError('Failed to fetch');
      if (hosted.slow > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, hosted.slow);
        });
      }
      return hosted.off ? bare404() : mint(init);
    }
    const answer = await options.rest?.(url, init);
    if (answer === undefined) throw new Error(`unrouted ${url}`);
    return answer;
  };
  (hosted as { fetch: typeof globalThis.fetch }).fetch = (async (
    url: string | URL,
    init?: RequestInit,
  ) => await route(String(url), init)) as typeof globalThis.fetch;
  return hosted;
}

/** A tab's hub for `hosted`, entered as pages enter it (`hubOf` over the client). */
export function tabOf(hosted: HostedLive, businessKey: string): LiveHub {
  return hubOf(
    new OperationsClient({ origin: '', businessKey, signedIn: true, fetch: hosted.fetch }),
  );
}

export interface Follower {
  readonly heard: LiveChange[];
  readonly stop: () => void;
  /** How many times the page was told `change`. */
  readonly count: (change?: LiveChange) => number;
}

/** What a page following `topic` on `hub` is told, until `stop`. */
export function follower(hub: LiveHub, topic: string): Follower {
  const heard: LiveChange[] = [];
  const stop = hub.follow(topic, (change) => heard.push(change));
  return {
    heard,
    stop,
    count: (change = 'changed') => heard.filter((told) => told === change).length,
  };
}

/** Fake timers for a hosted tab: the clock, timeouts and intervals; microtasks stay real. */
export const HOSTED_TIMERS: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
};
