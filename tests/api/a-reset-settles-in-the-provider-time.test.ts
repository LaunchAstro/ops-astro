// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #1042: a reset settles in the provider's time from its password update answer, so an old-password session on a provider clock up to the skew minute ahead is ended and the new sign-in straight after is served; a missing, malformed or far-off provider time ends the older sessions
//
// #1042. A session's sign-in stamp is the provider's clock, which the verifier
// serves up to 60 seconds ahead of the database. A reset settles no earlier
// than the second after the provider set the password, read from the update's
// answer (`updated_at`): a session the old password signed in on a fast
// provider clock is ended, and the person's own sign-in straight after the
// reset is served. With no usable time the reset ends the login's sessions up
// to the skew minute. The database's moment is the floor either way. Real
// Postgres, API and custody.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import {
  openResetWindow,
  settleResetWindow,
  type VerifiedSubject,
} from '../../packages/core-records/src/index.ts';
import { sessionEnded } from '../../packages/core-records/src/identity/sessions.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  answerWith,
  freshMember,
  mintToken,
  now,
  setPassword,
  usePasswordWorld,
  world,
} from './c40-password-set-world.ts';
import { json } from './c58-sessions-world.ts';

usePasswordWorld();

/** The provider's answer to the update, carrying `updated_at` as given (absent when undefined). */
function answerAt(updatedAt?: () => unknown): void {
  answerWith((request: IncomingMessage, response: ServerResponse) => {
    const id = (request.url ?? '').split('/').at(-1) ?? '';
    const at = updatedAt?.();
    json(200, {
      id,
      email: 'x@example.test',
      aud: 'authenticated',
      ...(at === undefined ? {} : { updated_at: at }),
    })(request, response);
  });
}

const signedIn = (subject: string, signedInAt: number): VerifiedSubject => ({
  provider: 'supabase',
  subject,
  sessionId: randomUUID(),
  assurance: { level: 'aal1', signedInAt, factorAt: null },
});

const ended = async (presented: VerifiedSubject): Promise<boolean> =>
  await world.db.app.withBusiness(world.alpha, async (tx) => await sessionEnded(tx, presented));

/** One login reset with `password`, its old-password session signed in `ahead` seconds fast. */
async function resetWithOldSession(name: string, ahead: number) {
  const member = await freshMember(name);
  const { subject } = member.presented;
  const old = signedIn(subject, now() + ahead);
  const answer = await setPassword(await mintToken(subject), `a new password for ${name}`);
  return { subject, old, status: answer.status };
}

it.skipIf(serverUrl === undefined)(
  'on a provider clock 30 s ahead, the old session is ended and the new sign-in straight after is served',
  async () => {
    let answeredAt = 0;
    answerAt(() => {
      answeredAt = Date.now() + 30_000;
      return new Date(answeredAt).toISOString();
    });
    const { subject, old, status } = await resetWithOldSession('provider-ahead', 30);
    // The person's own sign-in with the new password, stamped by the provider now.
    const fresh = signedIn(subject, now() + 30);
    expect(answeredAt).toBeGreaterThan(0);
    expect({ status, old: await ended(old), fresh: await ended(fresh) }).toStrictEqual({
      status: 200,
      old: true,
      fresh: false,
    });
  },
  60_000,
);

it.skipIf(serverUrl === undefined)(
  'an answer with no provider time ends a session signed in up to the skew minute ahead',
  async () => {
    answerAt();
    const { old, status } = await resetWithOldSession('provider-time-missing', 59);
    expect({ status, old: await ended(old) }).toStrictEqual({ status: 200, old: true });
  },
  60_000,
);

it.skipIf(serverUrl === undefined)(
  'a malformed provider time ends the older sessions and is never kept',
  async () => {
    answerAt(() => 'not a time');
    const malformed = await resetWithOldSession('provider-time-malformed', 30);
    answerAt(() => 12_345);
    const numeric = await resetWithOldSession('provider-time-number', 30);
    expect({
      malformed: { status: malformed.status, old: await ended(malformed.old) },
      numeric: { status: numeric.status, old: await ended(numeric.old) },
    }).toStrictEqual({
      malformed: { status: 200, old: true },
      numeric: { status: 200, old: true },
    });
  },
  60_000,
);

it.skipIf(serverUrl === undefined)(
  'a provider time far from the database clock is not trusted either way',
  async () => {
    // A day ahead would refuse every sign-in for a day; an hour behind would keep old sessions.
    answerAt(() => new Date(Date.now() + 86_400_000).toISOString());
    const ahead = await resetWithOldSession('provider-time-day-ahead', 30);
    const later = signedIn(ahead.subject, now() + 120);
    answerAt(() => new Date(Date.now() - 3_600_000).toISOString());
    const behind = await resetWithOldSession('provider-time-hour-behind', 30);
    expect({
      ahead: { status: ahead.status, old: await ended(ahead.old), later: await ended(later) },
      behind: { status: behind.status, old: await ended(behind.old) },
    }).toStrictEqual({
      ahead: { status: 200, old: true, later: false },
      behind: { status: 200, old: true },
    });
  },
  60_000,
);

it.skipIf(serverUrl === undefined)(
  'with the provider set early in its own second, a new sign-in as the reset answers is stamped past it and served',
  async () => {
    // The provider runs 30.5 s ahead and sets the password at 0.6 of a second here: 0.1 of its
    // own. This clock's next second comes at 0.5 of the provider's, still the second it set in.
    const AHEAD = 30_500;
    const member = await freshMember('provider-second');
    const { subject } = member.presented;
    let setAt = 0;
    answerWith((request, response) => {
      void (async () => {
        await delay((1600 - (Date.now() % 1000)) % 1000);
        setAt = Date.now() + AHEAD;
        json(200, { id: subject, updated_at: new Date(setAt).toISOString() })(request, response);
      })();
    });
    const answer = await setPassword(await mintToken(subject), 'a password set early');
    const old = signedIn(subject, Math.floor(setAt / 1000));
    const fresh = signedIn(subject, Math.floor((Date.now() + AHEAD) / 1000));
    expect({
      status: answer.status,
      old: await ended(old),
      fresh: await ended(fresh),
    }).toStrictEqual({ status: 200, old: true, fresh: false });
  },
  60_000,
);

/** How far from now, in seconds, a window settles when told the provider is `seconds` from now. */
async function movedBy(seconds: number): Promise<number> {
  const id = await world.db.app.withBusiness(
    world.alpha,
    async (tx) => await openResetWindow(tx, randomUUID()),
  );
  const at = Date.now();
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await settleResetWindow(tx, id, new Date(at + seconds * 1000));
  });
  const [row] = await world.db.admin.execute<{ readonly ms: number }>(
    'select (extract(epoch from settled_at) * 1000)::float8 as ms from ops.subject_resets where id = $1',
    [id],
  );
  return ((row?.ms ?? Number.NaN) - at) / 1000;
}

it.skipIf(serverUrl === undefined)(
  'a provider time moves the settle later by at most the skew minute, and never earlier',
  async () => {
    const near = async (seconds: number, least: number, most: number) => {
      const moved = await movedBy(seconds);
      return moved >= least && moved <= most ? 'near' : moved;
    };
    expect({
      ahead: await near(30, 30, 31),
      behind: await near(-30, -1, 5),
      dayAhead: await near(86_400, -1, 5),
      dayBehind: await near(-86_400, -1, 5),
    }).toStrictEqual({ ahead: 'near', behind: 'near', dayAhead: 'near', dayBehind: 'near' });
  },
  60_000,
);
