// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C58 team: a member ended by access.end keeps their old login refused, their address taken, and a re-invite under another address makes a new person whose login stands
//
// A teammate whose access was ended (`access.end`) and who is invited again
// keeps the team's rules as they were: their old login is refused with
// `AUTH_ACCESS_ENDED`; the address it signs in with stays taken, so the same
// address is refused; another address makes a new person with a new login,
// which stands, while the old login stays refused. Every name and address is
// made up.

import { describe, expect, it } from 'vitest';
import { standingOf, withStanding } from '../../packages/core-records/src/identity/index.ts';
import type { Member } from '../commands/fixture.ts';
import { as, c, codeOf, enrol, noDatabase, send, useClientLoginWorld, w } from './c39-c-world.ts';
import { addressFor, linkIn } from './c39-t-world.ts';
import { invited } from './enrolment-accept-world.ts';
import { signIn, useApiDoors } from './c39-c-api-doors.ts';
import { loginOf } from './c39-c-reinvite-world.ts';

useClientLoginWorld();
useApiDoors();

/** What sign-in's admission, the live recheck and the sign-in route answer the login's bearer. */
async function doors(
  login: Member,
): Promise<{ standing: string; recheck: string; signIn: string }> {
  const standing = await w.db.app.withBusiness(w.alpha, async (tx) => {
    const found = await standingOf(tx, login.presented, 'required');
    return 'refused' in found ? found.code : 'applied';
  });
  const recheck = await withStanding(
    w.db.app,
    w.alpha as never,
    login.presented,
    async () => await Promise.resolve('applied' as const),
  );
  return {
    standing,
    recheck: typeof recheck === 'string' ? recheck : recheck.code,
    signIn: (await signIn(login)).answer,
  };
}

const ENDED = {
  standing: 'AUTH_ACCESS_ENDED',
  recheck: 'AUTH_ACCESS_ENDED',
  signIn: 'AUTH_UNKNOWN_LOGIN',
};
const STANDS = { standing: 'applied', recheck: 'applied', signIn: 'business' };

describe.skipIf(noDatabase)('a teammate ended and invited again', () => {
  it('keeps the old login refused, refuses its address, and seats a new person under another', async () => {
    const first = await invited();
    expect((await enrol(first.token)).status).toBe(200);
    const member = await loginOf(first.id, w.alpha);
    expect(await doors(member)).toStrictEqual(STANDS);

    expect(codeOf(await as(c.admin, 'access.end', { holderId: member.personId }))).toBe('applied');
    expect(await doors(member)).toStrictEqual(ENDED);

    const same = await as(c.admin, 'invitation.create', {
      name: 'Jo Joiner',
      email: first.address,
      role: 'member',
    });
    expect(codeOf(same)).toBe('UNIQUE_VALUE_TAKEN');

    const made = await as(c.admin, 'invitation.create', {
      name: 'Jo Joiner',
      email: addressFor('joiner-again'),
      role: 'member',
    });
    expect(codeOf(made)).toBe('applied');
    const again = String((made as { recordId?: unknown }).recordId);
    expect(await send(again, w.alpha)).toMatchObject({ ok: true });
    expect((await enrol(linkIn(w.provider.outbox.at(-1)?.body).token)).status).toBe(200);
    const rejoined = await loginOf(again, w.alpha);

    expect(rejoined.personId).not.toBe(member.personId);
    expect(await doors(rejoined)).toStrictEqual(STANDS);
    expect(await doors(member)).toStrictEqual(ENDED);
  });
});
