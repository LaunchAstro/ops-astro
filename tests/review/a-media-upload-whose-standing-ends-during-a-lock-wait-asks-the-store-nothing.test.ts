// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2123 standing judged before the store: a start whose grant is revoked, or whose sign-in ends, while it waits on the review lock opens no upload; parts, complete and abandon signed out while they wait on the asset lock reach no store call; each wait is read from pg_stat_activity.
//
// #2123 (D2123-1): a store call is never undone by a rollback, so each media upload command
// judges its caller under the records' own locks and before the store is asked anything. A
// start that waits on the media review's lock while its writer's review grant is revoked opens
// no upload, refused as the door now refuses its writer; parts, complete and abandon calls that wait on the asset's lock while their
// sign-in is signed out sign, complete and abort nothing. Each is refused, writes no media row
// and leaves the store as it was. Each wait is the one Postgres reports, never a sleep. The
// control: the same call with its standing intact applies.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { signOutSession, type FactorProvider } from '../../packages/core-commands/src/index.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import type { Member } from '../commands/fixture.ts';
import { c35World, type C35World } from './c35-world.ts';
import type { MediaStoreDouble } from './media-store-double.ts';
import {
  mediaCommands,
  mediaState,
  outcome,
  type At,
  type MediaCommands,
  mediaStore,
} from './media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 media waits: DATABASE_URL is unset.');

let w: C35World;
let store: MediaStoreDouble;
let media: MediaCommands;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123wait');
  store = mediaStore();
  media = mediaCommands(w, store);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

/** A provider that confirms every sign-out and is asked for nothing else. */
const done = Promise.resolve({ ok: true, value: undefined } as const);
const provider: FactorProvider = {
  verifiedFactors: () => Promise.resolve({ ok: true, value: [] }),
  enrol: () => Promise.resolve({ ok: false, fault: 'refused' }),
  verify: () => Promise.resolve({ ok: false, fault: 'refused' }),
  remove: () => done,
  signOut: () => done,
};

/** `member` on a sign-in of its own, so signing it out ends that one alone. */
const signedIn = (member: Member): Member => ({
  ...member,
  presented: { ...member.presented, sessionId: randomUUID() },
});

const signOut = async (member: Member): Promise<void> => {
  const caller = { database: w.world.db.app, businessId: w.world.business };
  await signOutSession(
    { ...caller, presented: member.presented, accessToken: 'token' },
    {},
    provider,
  );
};

/**
 * `call` sent on a connection of its own while a fixture holds the row `lock` takes; once the
 * call waits on it in `statement`, `meanwhile` runs and commits, then the row is let go. What it
 * answered, and the store calls and media rows it left.
 */
async function staged(
  lock: string,
  args: readonly unknown[],
  statement: string,
  call: (at: At) => Promise<CommandResult>,
  meanwhile: () => Promise<void>,
): Promise<{ answer: string; calls: readonly string[]; rowsKept: boolean }> {
  const own = connect(w.world.db.appUrl, { max: 1 });
  const before = await mediaState(w);
  const calls = store.calls.length;
  try {
    const row = await hold(w.world.db.appUrl, w.world.business, async (tx) => {
      await tx.query(lock, [tx.businessId, ...args]);
    });
    let sent: Promise<CommandResult> | undefined;
    try {
      sent = call({ db: own });
      await waitingOn(w.world.db.admin, 'transactionid', statement);
      await meanwhile();
    } finally {
      await row.letGo();
    }
    const answer = outcome(await sent);
    return {
      answer,
      calls: store.calls.slice(calls),
      rowsKept: JSON.stringify(await mediaState(w)) === JSON.stringify(before),
    };
  } finally {
    await own.close();
  }
}

/** `member`'s review grants revoked, as the administrator. */
const revokeReviewKeys = async (member: Member): Promise<void> => {
  await w.world.db.admin.execute(
    `update public.grants set revoked_at = now()
      where business_id = $1 and subject_id = any($2::uuid[]) and collection = 'review'
        and revoked_at is null`,
    [w.world.business, [member.personId, member.actorId]],
  );
};

const REVIEW_LOCK = 'select 1 from public.reviews where business_id = $1 and id = $2 for update';
const ASSET_LOCK =
  'select 1 from public.review_media_assets where business_id = $1 and id = $2 for update';

describe.skipIf(serverUrl === undefined)('standing judged before the store', () => {
  it('a start whose review grant is revoked while it waits on the review opens no upload', async () => {
    const first = await media.sent(w.taskB, w.dee);
    const answered = await staged(
      REVIEW_LOCK,
      [first.reviewId],
      'for update of c',
      async (at) => await media.start(w.dee, w.taskB, {}, at),
      async () => await revokeReviewKeys(w.dee),
    );
    expect(answered).toStrictEqual({ answer: 'SCOPE_NOT_GRANTED', calls: [], rowsKept: true });
  });

  it('a start signed out while it waits on the review opens no upload', async () => {
    const first = await media.sent(w.taskA);
    const ava = signedIn(w.ava);
    const answered = await staged(
      REVIEW_LOCK,
      [first.reviewId],
      'for update of c',
      async (at) => await media.start(ava, w.taskA, {}, at),
      async () => await signOut(ava),
    );
    expect(answered).toStrictEqual({ answer: 'AUTH_SESSION_EXPIRED', calls: [], rowsKept: true });
  });

  it('parts, complete and abandon signed out while they wait on the asset reach no store', async () => {
    const { assetId } = await media.sent(w.taskA);
    const calls = [
      async (member: Member, at: At) => await media.parts(member, assetId, 4, at),
      async (member: Member, at: At) => await media.complete(member, assetId, at),
      async (member: Member, at: At) => await media.abandon(member, assetId, at),
    ];
    for (const call of calls) {
      const ava = signedIn(w.ava);
      // oxlint-disable-next-line no-await-in-loop -- each wait is staged alone
      const answered = await staged(
        ASSET_LOCK,
        [assetId],
        'review_media_assets',
        async (at) => await call(ava, at),
        async () => await signOut(ava),
      );
      expect(answered).toStrictEqual({ answer: 'AUTH_SESSION_EXPIRED', calls: [], rowsKept: true });
    }
    // The control: with its sign-in intact the same completion applies.
    expect(outcome(await media.complete(w.ava, assetId))).toBe('applied');
  });
});
