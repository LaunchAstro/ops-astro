// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277: `POST /api/b/<business>/live/realtime` mints a hosted page's token
// for Supabase Realtime (designs/live-board-updates.md, "The token").
//
// The body names the page topics the SSE stream takes (`topicsOf`: `board`,
// `task:<id>`, `conversation:<id>`, 1 to 32). Each is asked by today's own
// check, at the door: the board's (`liveStanding`, as `joinLiveBoard`), the
// task's (`task.execution`, as the task stream) and the conversation's
// (`admitConversations`). The token lists only the channel topics those
// checks admitted, `live:<business>:...`, for at most 300 seconds and never
// past the earliest expiry of the grants they stand on; the receive policy
// (`ops_live_may_receive`) lets it hear those topics and nothing else. A page
// topic refused is named in `refused` and listed nowhere. The board's check,
// which also reads the expiry, runs after the others, and a refusal of the
// whole sign-in by any check refuses the mint.
//
// The token carries no session id, email, `amr` or `aal`, so it signs no one
// in anywhere: the sign-in verifier refuses its `kid` (`auth/jwks.ts`), and
// the carriage join needs a first-factor time it does not have. It is never
// logged, traced or put in an error.

import type { Context, Hono } from 'hono';
import { sign } from 'hono/jwt';
import {
  admitConversations,
  isCommandRefusal,
  liveStanding,
  refuseCommand,
  refuseNotFound,
} from '../../packages/core-commands/src/index.ts';
import type {
  admitReads,
  CommandRefusal,
  LiveStanding,
} from '../../packages/core-commands/src/index.ts';
import type {
  BusinessId,
  Database,
  VerifiedSubject,
} from '../../packages/core-records/src/index.ts';
import type { LiveMinting } from './live-realtime-settings.ts';
import { TOPICS, topicsOf, type Watch } from './live.ts';
import { PREFIX } from '../../packages/core-wire/src/index.ts';

export const LIVE_ISSUER = 'ops-astro-live';
export const LIVE_AUDIENCE = 'ops-live';
/** A token's longest life, in seconds; a page mints again every 240. */
export const LIVE_TOKEN_SECONDS = 300;
/** The most channel topics one token lists. */
export const MOST_CHANNEL_TOPICS = 64;

export interface LiveRealtimeOptions {
  readonly minting: LiveMinting;
  /** The task stream's check, `reads/execute.ts`'s `admitReads`. */
  readonly admit: typeof admitReads;
  /** The time in whole seconds, for tests; the clock otherwise. */
  readonly now?: () => number;
}

export interface LiveToken {
  readonly token: string;
  readonly exp: number;
  readonly url: string;
  readonly apiKey: string;
  /** Each admitted page topic and the channel topics that serve it. */
  readonly topics: Readonly<Record<string, readonly string[]>>;
  readonly refused: readonly string[];
}

const invalid = (): CommandRefusal => refuseCommand('FIELD_VALUE_INVALID', ['topics'], [TOPICS]);
const tooMany = (): CommandRefusal =>
  refuseCommand(
    'FIELD_VALUE_INVALID',
    ['topics'],
    [`Ask for fewer topics: one token lists at most ${String(MOST_CHANNEL_TOPICS)}.`],
  );

/**
 * The channel topics each task and conversation page topic its check admits;
 * a page topic refused is left out. A refusal of the whole sign-in refuses the
 * mint.
 */
async function admittedWatches(
  database: Database,
  live: LiveRealtimeOptions,
  businessId: BusinessId,
  presented: VerifiedSubject,
  watches: readonly Watch[],
): Promise<ReadonlyMap<string, readonly string[]> | CommandRefusal> {
  const served = new Map<string, readonly string[]>();
  const tasks = watches.filter((watch) => watch.kind !== 'conversation');
  const chats = watches.filter((watch) => watch.kind === 'conversation');
  if (tasks.length > 0) {
    const requests = tasks.map((watch) => ({
      read: 'task.execution' as const,
      recordId: watch.taskId,
    }));
    const answers = await live.admit(database, businessId, presented, requests, 'door');
    if (isCommandRefusal(answers)) return answers;
    tasks.forEach((watch, at) => {
      const answer = answers[at];
      if (answer !== undefined && !isCommandRefusal(answer) && answer.recordId === watch.taskId) {
        served.set(watch.label, [`task:${watch.taskId}`, 'settings']);
      }
    });
  }
  if (chats.length > 0) {
    const ids = chats.map((watch) => watch.taskId);
    const answers = await admitConversations(database, businessId, presented, ids, 'door');
    if (isCommandRefusal(answers)) return answers;
    chats.forEach((watch, at) => {
      if (answers[at] === watch.taskId) served.set(watch.label, [`conversation:${watch.taskId}`]);
    });
  }
  return served;
}

/** The token for the page topics `body` names, or the refusal. */
export async function mintLiveToken(
  database: Database,
  live: LiveRealtimeOptions,
  businessId: BusinessId,
  presented: VerifiedSubject,
  body: Readonly<Record<string, unknown>>,
): Promise<LiveToken | CommandRefusal> {
  const asked = body['topics'];
  if (!Array.isArray(asked) || !asked.every((topic) => typeof topic === 'string')) {
    return invalid();
  }
  const named = topicsOf(asked as readonly string[]);
  if (named === undefined) return invalid();
  // The task and conversation checks first, then the standing: the access and
  // the grants' expiry are read after the last check, so a sign-in refused or a
  // grant issued while one ran is seen before anything is signed.
  const watched = await admittedWatches(database, live, businessId, presented, named.watches);
  if (isCommandRefusal(watched)) return watched;
  const standing = await liveStanding(database, businessId, presented, named.board);
  if (isCommandRefusal(standing)) return standing;
  const served = new Map(watched);
  if (named.board && standing.board !== undefined) served.set('board', standing.board);
  const pages = asked as readonly string[];
  const refused = pages.filter((page) => !served.has(page));
  if (served.size === 0) return refuseNotFound();

  const channel = (topic: string): string => `live:${businessId}:${topic}`;
  const topics = Object.fromEntries(
    pages.flatMap((page) => {
      const own = served.get(page);
      return own === undefined ? [] : [[page, own.map((topic) => channel(topic))]];
    }),
  );
  const listed = [...new Set(Object.values(topics).flat())];
  if (listed.length > MOST_CHANNEL_TOPICS) return tooMany();

  const signed = await signedFor(live, standing, businessId, listed);
  if (signed === undefined) return refuseNotFound();
  return { ...signed, url: live.minting.url, apiKey: live.minting.apiKey, topics, refused };
}

/** The token for `listed`, until the earlier of 300 seconds and its grants' expiry; none if that has passed. */
async function signedFor(
  live: LiveRealtimeOptions,
  standing: LiveStanding,
  businessId: BusinessId,
  listed: readonly string[],
): Promise<{ readonly token: string; readonly exp: number } | undefined> {
  const now = live.now?.() ?? Math.floor(Date.now() / 1000);
  const exp = Math.min(now + LIVE_TOKEN_SECONDS, standing.expiresAt ?? Number.POSITIVE_INFINITY);
  if (exp <= now) return undefined;
  const claims = {
    iss: LIVE_ISSUER,
    aud: LIVE_AUDIENCE,
    role: 'authenticated',
    sub: standing.personId,
    iat: now,
    exp,
    ops_live: { b: businessId, t: listed },
  };
  return { token: await sign(claims, live.minting.key, 'ES256'), exp };
}

/** The API's door, as `app.ts` runs it for the person prefix. */
export interface LiveDoor {
  readonly database: Database;
  readonly admit: (context: Context) => Promise<
    | Response
    | {
        readonly businessId: string;
        readonly presented: VerifiedSubject;
        readonly body: Readonly<Record<string, unknown>>;
      }
  >;
  readonly refuse: (context: Context, refusal: CommandRefusal) => Response;
}

/** `POST /api/b/<business>/live/realtime`: the token, never cached. */
export function mountLiveRealtime(api: Hono, live: LiveRealtimeOptions, door: LiveDoor): void {
  api.post(`${PREFIX.person}:businessKey/live/realtime`, async (context) => {
    const admitted = await door.admit(context);
    if (admitted instanceof Response) return admitted;
    const { businessId, presented, body } = admitted;
    const minted = await mintLiveToken(door.database, live, businessId, presented, body);
    if (isCommandRefusal(minted)) return door.refuse(context, minted);
    context.header('cache-control', 'private, no-store');
    return context.json(minted);
  });
}
