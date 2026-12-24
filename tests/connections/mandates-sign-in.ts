// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-ins `mandates-world.ts` sends its members' commands with.

import { ISSUER, tokenFor } from '../api/fixture.ts';
import type { Member } from '../commands/fixture.ts';
import { signBearer } from '../support/sign-in.ts';

/** A fresh second factor (the default), none, one past the window, or one ahead of the clock past its skew. */
export type SignIn = 'fresh' | 'no-factor' | 'stale-factor' | 'ahead-factor';

export async function bearer(who: Member, signIn: SignIn): Promise<string> {
  if (signIn === 'fresh') return await tokenFor(who.presented.subject, { secondFactor: true });
  if (signIn === 'no-factor') return await tokenFor(who.presented.subject);
  const now = Math.floor(Date.now() / 1000);
  const at = signIn === 'ahead-factor' ? now + 120 : now - 2 * 60 * 60;
  return await signBearer({
    sub: who.presented.subject,
    aud: 'authenticated',
    iss: ISSUER,
    role: 'authenticated',
    exp: now + 600,
    aal: 'aal2',
    amr: [
      { method: 'password', timestamp: now - 2 * 60 * 60 },
      { method: 'totp', timestamp: at },
    ],
  });
}
