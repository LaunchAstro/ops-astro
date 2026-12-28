// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a renewal's endings (the cookie given back at sign-out, an idle renewal, the idle sweep on another adoption) take the session-ending keys and wait for a write's last ask of that session, so a sign-out never answers while a write of its session can still commit
//
// The renewal's endings take the session-ending keys (`ending-keys.ts`) as
// every other ending does: a write asks after its session last with the
// session's key held shared (`sessionEndedHeld`) until it commits, so an ending
// that takes the key exclusively waits for that write, and a sign-out never
// answers "signed out" while a write of the session it ends can still commit.
// Here a transaction holds the keys as a write's last ask holds them, and:
// - the renewable cookie given back at sign-out waits for it, then ends the session;
// - a renewal of a session idle past the limit waits for it, then ends the session;
// - the sweep that ends an idle session on another session's adoption waits for it.
// Each wait is observed in `pg_blocking_pids` before the hold is let go.

import { describe, expect, it } from 'vitest';
import { sessionKey, subjectKey } from '../../packages/core-records/src/identity/ending-keys.ts';
import {
  advisoryLock,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { serverUrl } from '../acceptance/world.ts';
import { backendPid, blockedBy } from '../identity/factor-ending-keys-fixture.ts';
import { hold, type Held } from '../support/lock-waits.ts';
import { ended, idleFor } from './renewal-rows.ts';
import {
  adopted,
  giveBack,
  member,
  renew,
  useRenewalWorld,
  world,
  type Answered,
  type Session,
} from './renewal-world.ts';

useRenewalWorld('renewalendkeys');

const IDLE_PAST = 8 * 60 * 60 + 60;

/** A write's last ask after `session`, as the envelope makes it: its keys held shared until commit. */
async function lastAsk(session: Session): Promise<{ readonly held: Held; readonly pid: number }> {
  let pid = 0;
  const held = await hold(world.db.appUrl, world.alpha, async (tx: TenantQuery) => {
    pid = await backendPid(tx);
    await advisoryLock(tx, subjectKey(session.subject), 'shared');
    await advisoryLock(tx, sessionKey(session.sessionId), 'shared');
  });
  return { held, pid };
}

/** `work` started behind the held ask: it waits, and finishes only once the ask is let go. */
async function behind<T>(
  ask: { readonly held: Held; readonly pid: number },
  work: () => Promise<T>,
  what: string,
): Promise<T> {
  let settled = false;
  const running = work().finally(() => {
    settled = true;
  });
  try {
    await blockedBy(world.db.admin, ask.pid, () => settled, what);
    expect(settled).toBe(false);
  } finally {
    await ask.held.letGo();
  }
  return await running;
}

describe.skipIf(serverUrl === undefined)('a renewal’s ending waits for a write’s last ask', () => {
  it('the renewable cookie given back at sign-out waits for the write, then ends the session', async () => {
    const session = await adopted();
    const ask = await lastAsk(session);
    const given: Answered = await behind(
      ask,
      async () => await giveBack(session.token),
      'the give-back',
    );
    expect(given.status, given.text).toBe(200);
    expect(await ended(session.sessionId)).toBe(true);
  });

  it('a renewal of a session idle past the limit waits for the write, then ends the session', async () => {
    const session = await adopted();
    await idleFor(session.sessionId, IDLE_PAST);
    const ask = await lastAsk(session);
    const renewed = await behind(ask, async () => await renew(session.token), 'the renewal');
    expect(renewed.code, renewed.text).toBe('AUTH_SESSION_IDLE');
    expect(await ended(session.sessionId)).toBe(true);
  });

  it('the sweep that ends an idle session on another’s adoption waits for the write', async () => {
    const idle = await adopted();
    await idleFor(idle.sessionId, IDLE_PAST);
    const ask = await lastAsk(idle);
    const subject = await member();
    await behind(ask, async () => await adopted({ subject }), 'the adoption’s sweep');
    expect(await ended(idle.sessionId)).toBe(true);
  });
});
