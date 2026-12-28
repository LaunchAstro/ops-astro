// SPDX-License-Identifier: AGPL-3.0-only
//
// Sign-out's server half (C23, C58), run after the tab has already forgotten
// the session. `session.end` must land before the sign-out route ends the
// session, or it is refused as an ended session and the sign-out is never
// recorded. So it is waited for, but briefly, and its errors are ignored.

import type { PendingWrite } from './session/pending-writes.ts';
import { ACCESS_ENDED, NO_MEMBERSHIP } from './operations/session-endings.ts';
import { signOutOf } from './session/sign-in.ts';
import type { Session } from './session/token.ts';

/** How long sign-out waits for `session.end` before ending the session anyway. */
export const SESSION_END_WAIT_MS = 2000;

/** The pending saves have their own bound before the existing session-end wait. */
export const PENDING_WRITE_WAIT_MS = 2000;

async function drain(writes: readonly PendingWrite[]): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<void>((done) => {
    timer = setTimeout(() => {
      controller.abort();
      done();
    }, PENDING_WRITE_WAIT_MS);
  });
  try {
    const sent = Promise.allSettled(writes.map(async (write) => await write(controller.signal)));
    await Promise.race([sent, waited]);
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
}

export async function endThenSignOut(
  record: () => Promise<unknown>,
  route: Parameters<typeof signOutOf>[0],
  ended: Parameters<typeof signOutOf>[1],
  writes: readonly PendingWrite[] = [],
): Promise<void> {
  if (writes.length > 0) await drain(writes);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<void>((done) => {
    timer = setTimeout(done, SESSION_END_WAIT_MS);
  });
  // Answered, refused or failed: either way the sign-out goes on.
  const recorded = record().catch((error: unknown) => error);
  await Promise.race([recorded, waited]);
  clearTimeout(timer);
  await signOutOf(route, ended);
}

/**
 * A session ended because the person's access did (#4145): its sign-in and its cookie end at the
 * API too, best effort. The API refuses such a sign-out and still ends that sign-in in every
 * business and at the provider (`signOutRefused`); only the API can clear the cookie. A 401's
 * cookie went with that answer. The calls name the ended sign-in alone, so one made meanwhile
 * keeps its own. App forgets the session first (`sessionRef`), so refusals that land together end
 * it once.
 */
export function signOutEndedAccess(
  route: Parameters<typeof signOutOf>[0],
  ended: Session,
  code: string,
): void {
  if (code !== ACCESS_ENDED && code !== NO_MEMBERSHIP) return;
  if (ended.sessionId === undefined) return;
  void signOutOf(route, ended);
}
