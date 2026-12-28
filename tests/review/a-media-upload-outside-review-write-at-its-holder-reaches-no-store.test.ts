// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #2123 door matrix: a party-B-only writer naming a client A, another business's or a made-up upload is refused SCOPE_NOT_GRANTED alike; a business-wide writer naming another business's or a made-up one, NOT_FOUND; no review key and an agent credential are refused; nothing is written in either business and the store is asked nothing.
//
// #2123 (D2123-7's door matrix): every media upload command is `review:write` at the review's
// holder, judged by the door on the task's client for a start and on the asset's review's client
// for the rest. A party-B-only writer (dee) naming a client A upload, another business's upload
// or a made-up id is refused the same `SCOPE_NOT_GRANTED` on each, so the answer tells nothing
// of which exists. A business-wide writer (ava) naming another business's upload or a made-up
// id is refused `NOT_FOUND`, as is beta's member (eve) naming alpha's. A member with no review
// key (cal) is refused at the door. An agent credential is refused by the surface: no agent
// entry reaches these commands (#2774). Each refusal writes no media row in either business
// and asks the store nothing. The controls: dee's own client B upload, and ava's on client A,
// apply.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { c35World, type C35World } from './c35-world.ts';
import type { MediaStoreDouble } from './media-store-double.ts';
import { renderOf } from './media-world.ts';
import {
  BODY,
  mediaCommands,
  mediaState,
  outcome,
  type MediaCommands,
  mediaStore,
} from './media-command-world.ts';
import type { Member } from '../commands/fixture.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 media door: DATABASE_URL is unset.');

let w: C35World;
let store: MediaStoreDouble;
let media: MediaCommands;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123door');
  store = mediaStore();
  media = mediaCommands(w, store);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

type Attempt = readonly [label: string, run: () => Promise<CommandResult>, code: string];

/** Each of parts, complete and abandon by `member` on `assetId`, in `business`. */
const onAsset = (
  member: Member,
  assetId: string,
  code: string,
  business?: string,
): readonly Attempt[] => {
  const at = business === undefined ? {} : { business };
  return [
    [`parts ${assetId}`, async () => await media.parts(member, assetId, 4, at), code],
    [`complete ${assetId}`, async () => await media.complete(member, assetId, at), code],
    [`abandon ${assetId}`, async () => await media.abandon(member, assetId, at), code],
  ];
};

/** Sol's door matrix: who names what, and the one answer each gets. */
const matrix = (clientA: string, beta: string, madeUp: string): readonly Attempt[] => [
  ['dee start on client A', async () => await media.start(w.dee, w.taskA), 'SCOPE_NOT_GRANTED'],
  ...onAsset(w.dee, clientA, 'SCOPE_NOT_GRANTED'),
  ...onAsset(w.dee, beta, 'SCOPE_NOT_GRANTED'),
  ...onAsset(w.dee, madeUp, 'SCOPE_NOT_GRANTED'),
  ['ava start on beta', async () => await media.start(w.ava, w.betaTask), 'NOT_FOUND'],
  ['ava start made up', async () => await media.start(w.ava, madeUp), 'NOT_FOUND'],
  ...onAsset(w.ava, beta, 'NOT_FOUND'),
  ...onAsset(w.ava, madeUp, 'NOT_FOUND'),
  ...onAsset(w.eve, clientA, 'NOT_FOUND', w.beta),
  ['cal start', async () => await media.start(w.cal, w.taskA), 'SCOPE_NOT_GRANTED'],
  ...onAsset(w.cal, clientA, 'SCOPE_NOT_GRANTED'),
];

describe.skipIf(serverUrl === undefined)('the media door matrix', () => {
  it("refuses each command outside the caller's review:write at the holder, storing nothing", async () => {
    const clientA = await media.sent(w.taskA);
    const clientB = await media.sent(w.taskB, w.dee);
    const beta = await media.sent(w.betaTask, w.eve, { business: w.beta });
    const madeUp = randomUUID();

    const attempts = matrix(clientA.assetId, beta.assetId, madeUp);
    const before = await mediaState(w);
    const calls = store.calls.length;
    const seen = [];
    for (const [label, run] of attempts) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is read alone
      seen.push([label, outcome(await run())]);
    }
    expect(seen).toStrictEqual(attempts.map(([label, , code]) => [label, code]));
    expect(await mediaState(w)).toStrictEqual(before);
    expect(store.calls.slice(calls)).toStrictEqual([]);

    // The controls: each writer's own client's upload completes.
    expect(outcome(await media.complete(w.dee, clientB.assetId))).toBe('applied');
    expect(outcome(await media.complete(w.ava, clientA.assetId))).toBe('applied');
  });

  it('refuses an agent credential every media command, storing nothing', async () => {
    const clientA = await media.sent(w.taskA);
    const picked = await w.pickUpUnder(w.ava, 'Upload the cut', w.partyA);
    const asAgent = async (body: Readonly<Record<string, unknown>>) =>
      outcome(await w.world.asAgent({ operationId: randomUUID(), ...body }, picked.credential));
    const before = await mediaState(w);
    const calls = store.calls.length;
    const codes = [
      await asAgent({ command: 'media.upload_start', taskId: picked.taskId, ...renderOf(BODY) }),
      await asAgent({ command: 'media.upload_parts', assetId: clientA.assetId, want: 4 }),
      await asAgent({ command: 'media.upload_complete', assetId: clientA.assetId }),
      await asAgent({ command: 'media.upload_abandon', assetId: clientA.assetId }),
    ];
    for (const code of codes) expect(code).not.toBe('applied');
    expect(new Set(codes).size).toBe(1);
    expect(await mediaState(w)).toStrictEqual(before);
    expect(store.calls.slice(calls)).toStrictEqual([]);
  });
});
