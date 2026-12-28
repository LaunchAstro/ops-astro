// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2123 composed API: the shipped default answers MEDIA_STORE_OFF on the route and the command line and writes nothing; ApiConfig.mediaStore makes a start apply on both; upload starts are counted from committed rows across two composed APIs on one database, per credential and per business.
//
// #2123 through the composed API (`composeApi`: its business lookup, sign-in, quota gate and
// middleware), on C35's world over one throwaway database:
// - The shipped default has no media store: each of the four media upload commands answers
//   `MEDIA_STORE_OFF` (501) in plain words, on the command line as on the route, and writes no
//   media row.
// - With the stand-in set as `ApiConfig.mediaStore`, the same start applies, the command line
//   answering as the route.
// - Upload starts are limited from the committed uploads themselves (D2123-5), so two composed
//   APIs (two serving processes) over one database count one burst: past the per-credential
//   limit the start is refused `QUOTA_EXCEEDED` naming `mediaUploads` and `actor` on either
//   process, another person still starts, and past the business's limit that person is refused
//   naming `business`. Each refusal writes no upload row and asks the store nothing.

import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { composeApi } from '../../apps/api/server.ts';
import { createCli } from '../../apps/cli/client.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { QUOTAS, type QuotaLimits } from '../../packages/core-records/src/index.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/runtime-config.ts';
import { pathOf, PREFIX, type CommandName } from '../../packages/core-wire/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { testSignIn } from '../support/sign-in.ts';
import { ISSUER, tokenFor } from './fixture.ts';
import type { Member } from '../commands/fixture.ts';
import { c35World, type C35World } from '../review/c35-world.ts';
import type { MediaStoreDouble } from '../review/media-store-double.ts';
import { renderOf } from '../review/media-world.ts';
import { BODY, mediaCommands, mediaState, mediaStore } from '../review/media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 composed media: DATABASE_URL is unset.');

let w: C35World;
let key: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123api');
  const [row] = await w.world.db.admin.execute<{ key: string }>(
    'select key from public.businesses where id = $1',
    [w.world.business],
  );
  key = row!.key;
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

const served = (config: { mediaStore?: MediaStoreDouble; limits?: QuotaLimits } = {}): Hono =>
  composeApi({
    keys: runtimeKeys({ ...process.env }),
    database: w.world.db.app,
    admin: w.world.db.admin,
    signIn: testSignIn(ISSUER),
    executeRead,
    ...(config.mediaStore === undefined ? {} : { mediaStore: config.mediaStore }),
    ...(config.limits === undefined ? {} : { quota: { limits: config.limits } }),
  }).app;

interface Answer {
  readonly status: number;
  readonly code: unknown;
  readonly body: Record<string, unknown>;
}

/** `command` posted by `member` to `api`'s person route. */
async function route(api: Hono, member: Member, command: CommandName, body: object) {
  const response = await api.fetch(
    new Request(`http://api.test${PREFIX.person}${key}${pathOf(command)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await tokenFor(member.presented.subject)}`,
      },
      body: JSON.stringify({ operationId: randomUUID(), ...body }),
    }),
  );
  const parsed = (await response.json()) as Record<string, unknown>;
  return { status: response.status, code: parsed['code'] ?? 'applied', body: parsed } as Answer;
}

/** The same through the command line's client, its transport the served app. */
async function line(api: Hono, member: Member, command: CommandName, body: object) {
  const cli = createCli({
    businessKey: key,
    credential: await tokenFor(member.presented.subject),
    entry: 'person',
    transport: async (path, sent, bearer) =>
      await api.fetch(
        new Request(`http://api.test${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
          body: sent,
        }),
      ),
  });
  const answer = await cli.run(command, { operationId: randomUUID(), ...body });
  const parsed = (answer.body ?? {}) as Record<string, unknown>;
  return { status: answer.status, code: parsed['code'] ?? 'applied', body: parsed } as Answer;
}

const start = (taskId: string) => ({ taskId, ...renderOf(BODY) });

/** One call on the route and the same on the command line, in that order. */
const both = async (api: Hono, command: CommandName, body: object): Promise<Answer[]> => [
  await route(api, w.ava, command, body),
  await line(api, w.ava, command, body),
];

/** The fields of an applied answer's detail. */
const shape = (answer: Answer): string[] =>
  Object.keys((answer.body['detail'] ?? {}) as object).toSorted();

async function shippedOff(): Promise<void> {
  // An upload of ava's to name, started where a store is set (the command layer's seam).
  const { assetId } = await mediaCommands(w, mediaStore()).sent(w.taskA);
  const api = served();
  const before = await mediaState(w);
  const calls: readonly (readonly [CommandName, object])[] = [
    ['media.upload_start', start(w.taskA)],
    ['media.upload_parts', { assetId, want: 1 }],
    ['media.upload_complete', { assetId }],
    ['media.upload_abandon', { assetId }],
  ];
  for (const [command, body] of calls) {
    // oxlint-disable-next-line no-await-in-loop -- each answer is read alone
    const answers = await both(api, command, body);
    for (const answer of answers) {
      expect([command, answer.status, answer.code]).toStrictEqual([
        command,
        501,
        'MEDIA_STORE_OFF',
      ]);
    }
    expect(answers[0]!.body).toStrictEqual(answers[1]!.body);
  }
  expect(await mediaState(w)).toStrictEqual(before);
}

async function storeSet(): Promise<void> {
  const store = mediaStore();
  const answers = await both(served({ mediaStore: store }), 'media.upload_start', start(w.taskA));
  for (const answer of answers)
    expect([answer.status, answer.code]).toStrictEqual([200, 'applied']);
  expect(shape(answers[0]!)).toStrictEqual(['assetId', 'partBytes', 'partCount', 'reviewId']);
  expect(shape(answers[1]!)).toStrictEqual(shape(answers[0]!));
  expect(store.calls).toStrictEqual(['open', 'open']);
}

/** Two composed APIs over one database, the upload limits set `room` past what is started. */
async function twoProcesses(room: { actor: number; business: number }) {
  const [counted] = await w.world.db.admin.execute<{ n: number }>(
    'select count(*)::int as n from public.review_media_assets where business_id = $1',
    [w.world.business],
  );
  const n = counted?.n ?? 0;
  const limits: QuotaLimits = {
    ...QUOTAS,
    mediaUploads: {
      windowMs: 3_600_000,
      actor: n + room.actor,
      person: n + room.business,
      business: n + room.business,
      businessBytesPerDay: 1024 ** 3,
    },
  };
  const store = mediaStore();
  return {
    store,
    one: served({ mediaStore: store, limits }),
    two: served({ mediaStore: store, limits }),
  };
}

async function oneBurst(): Promise<void> {
  const { store, one, two } = await twoProcesses({ actor: 2, business: 3 });
  const codeOf = async (api: Hono, member: Member, taskId: string) =>
    (await route(api, member, 'media.upload_start', start(taskId))).code;
  // ava started every upload so far: two more reach her limit, on either process.
  expect(await codeOf(one, w.ava, w.taskA)).toBe('applied');
  expect(await codeOf(two, w.ava, w.taskA)).toBe('applied');
  const over = await route(two, w.ava, 'media.upload_start', start(w.taskA));
  expect([over.status, over.code, over.body['names']]).toStrictEqual([
    429,
    'QUOTA_EXCEEDED',
    ['mediaUploads', 'actor'],
  ]);
  // dee is another person: below every limit of hers, and at the business's limit after one.
  expect(await codeOf(one, w.dee, w.taskB)).toBe('applied');
  const full = await route(two, w.dee, 'media.upload_start', start(w.taskB));
  expect([full.code, full.body['names']]).toStrictEqual([
    'QUOTA_EXCEEDED',
    ['mediaUploads', 'business'],
  ]);
  expect(store.calls).toStrictEqual(['open', 'open', 'open']);
}

describe.skipIf(serverUrl === undefined)('media uploads on the composed API', () => {
  it('ships with no media store: every media command answers MEDIA_STORE_OFF on both', shippedOff);
  it(
    'with ApiConfig.mediaStore set, a start applies on the route and on the command line',
    storeSet,
  );
  it(
    'counts one burst of starts across two serving processes, per credential and per business',
    oneBurst,
  );
});
