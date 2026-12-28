// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A revoked client login's person is given a login again at the same address only once the ending has settled and the provider's user has let the address go (re-keyed, still banned); the old bearer stays AUTH_ACCESS_ENDED, the new login stands, another business's live login still holds the address, and a teammate's ended login is never let go
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// A revoked client login's person given a login again at the same address.
// The ended login holds its address until the endings loop has settled its
// ending and the provider's user has given the address up (moved to a
// reserved address, still banned); only then is its mapping switched off,
// which is what every held-address rule reads, so the same address can be
// invited again. The old bearer stays refused at every door (sign-in keeps
// its one concealing refusal), the new login stands through the same doors,
// and the provider holds the address under the new login alone. Another
// business's live login on the address still refuses it. A teammate's ended
// login is never let go. Every name and address is made up.

import { describe, expect, it } from 'vitest';
import {
  as,
  c,
  codeOf,
  enrol,
  inviteLogin,
  newClient,
  newContact,
  noDatabase,
  placed,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { invited } from './enrolment-accept-world.ts';
import { signIn, useApiDoors } from './c39-c-api-doors.ts';
import { acceptedAt, doorsFor, ENDED, loginOf, STANDS } from './c39-c-reinvite-world.ts';
import {
  endedAndSettled,
  holderOf,
  mappingOf,
  pass,
  provider,
  provisionOf,
  released,
  useProviderStandIn,
} from './client-login-address-release-world.ts';

useClientLoginWorld();
useApiDoors();
useProviderStandIn();

describe.skipIf(noDatabase)("a revoked client login's address given again", () => {
  it('re-invites the same person at the same address once the provider has let the ended login go', async () => {
    const at = await placed();
    const first = await endedAndSettled(at);
    // Settled, but the provider's user still holds the address: refused, as before.
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');
    expect(await mappingOf(first.login_id)).toEqual({ active: true });

    expect(await pass()).toMatchObject({ faults: 0 });
    expect(await mappingOf(first.login_id)).toEqual({ active: false });
    expect(holderOf(released(first.subject))).toEqual({ id: first.subject, banned: true });
    expect(holderOf(at.address)).toEqual({ banned: false });

    const second = await acceptedAt(at);
    expect(second.login.personId).toBe(at.personId);
    await pass();
    const made = await provisionOf(second.invitationId);
    expect(made).toMatchObject({ state: 'done' });
    expect(made.subject).not.toBe(first.subject);
    expect(holderOf(at.address)).toEqual({ id: made.subject, banned: false });
    expect(await mappingOf(made.login_id)).toEqual({ active: true });

    expect(await doorsFor(first.login, at)).toStrictEqual(ENDED);
    expect(await doorsFor(second.login, at)).toStrictEqual(STANDS);
    // The sign-in route gives the old bearer no business key and ends its provisional session.
    expect(await signIn(first.login)).toStrictEqual({
      answer: 'AUTH_UNKNOWN_LOGIN',
      key: undefined,
      ended: true,
    });
    expect(await signIn(second.login)).toStrictEqual({
      answer: 'business',
      key: expect.any(String),
      ended: false,
    });
    // A further pass asks the provider nothing more about either login.
    const asked = provider().asked.length;
    await pass();
    expect(provider().asked.slice(asked)).toStrictEqual([]);
  });

  it('still refuses the address while another business’s live login holds it', async () => {
    const at = await placed();
    await endedAndSettled(at);
    await pass();
    // Let go here, bravo gives the address to its own client's contact, who accepts.
    const elsewhere = await newClient(w.bravo);
    const bea = await newContact(w.bravo, elsewhere, at.address);
    const bravo = await acceptedAt({
      business: w.bravo,
      clientId: elsewhere,
      personId: bea,
      address: at.address,
    });
    await pass();
    expect(holderOf(at.address)).toEqual({
      id: (await provisionOf(bravo.invitationId)).subject,
      banned: false,
    });
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');
  });

  it('never lets a teammate’s ended login go, so its address stays held', async () => {
    const sent = await invited();
    expect((await enrol(sent.token)).status).toBe(200);
    await pass();
    const made = await provisionOf(sent.id);
    const member = await loginOf(sent.id, w.alpha);
    expect(codeOf(await as(c.admin, 'access.end', { holderId: member.personId }))).toBe('applied');
    await pass();
    await pass();
    expect(holderOf(sent.address)).toEqual({ id: made.subject, banned: true });
    expect(await mappingOf(made.login_id)).toEqual({ active: true });
  });
});
