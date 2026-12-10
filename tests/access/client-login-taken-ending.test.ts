// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// A client login the provider refused as `taken` (the address held there under
// another id) has its mapping switched off and can never sign in. Revoking it
// writes its access ending as for any other login, so its person is the
// client's contact again: listed, corrected and invited at another address,
// where their next login is made. That second login revoked, every login of
// theirs holds one ending and they are listed again. A `taken` answer that
// comes after the revoke changes nothing the revoke wrote. Every name and
// address is made up.

import { describe, expect, it } from 'vitest';
import {
  settleAccessEndings,
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { as, c, noDatabase, placed, useClientLoginWorld, w, type Placed } from './c39-c-world.ts';
import { addressFor } from './c39-t-world.ts';
import { latch, one } from './enrolment-accept-world.ts';
import { acceptedAt, cardAddress, contactsOf, revoked } from './c39-c-reinvite-world.ts';

useClientLoginWorld();

const done = async (): Promise<ProviderAnswer<void>> =>
  await Promise.resolve({ ok: true, value: undefined });

/** A provider whose make answers `value` once `gate` opens, and whose ban is done. */
function answering(
  value: 'made' | 'taken',
  gate: Promise<void> = Promise.resolve(),
): LoginProvider {
  return {
    endSessions: done,
    deactivate: done,
    createUser: async () => {
      await gate;
      return { ok: true, value };
    },
  };
}

type Provision = {
  readonly id: string;
  readonly login_id: string;
};

const provisionOf = async (invitationId: string): Promise<Provision> =>
  await one<Provision>('select id, login_id from login_provisions where invitation_id = $1', [
    invitationId,
  ]);

/** The make of one provision, as the endings loop's settle sends it. */
const made = async (at: Placed, provider: LoginProvider, id: string) =>
  await settleLoginProvisions(w.db.app, at.business as BusinessId, provider, { only: [id] });

/** The endings loop's provider steps for this business's endings, none shared elsewhere. */
const settled = async (at: Placed) =>
  await settleAccessEndings(w.db.app, at.business as BusinessId, answering('made'), {
    sharedElsewhere: async () => await Promise.resolve(false),
  });

const mappingOf = async (loginId: string) =>
  await one<{ active: boolean }>('select active from person_logins where login_id = $1', [loginId]);

/** Each of the person's logins: its endings and whether they are settled, in the order made. */
const endingsPerLogin = async (personId: string) =>
  await w.db.admin.execute<{ endings: number; settled: boolean }>(
    `select (select count(*)::int from access_endings e
              where e.business_id = pl.business_id and e.login_id = pl.login_id) as endings,
            not exists (select 1 from access_endings e
                         where e.business_id = pl.business_id and e.login_id = pl.login_id
                           and (e.sessions_ended_at is null or e.login_deactivated_at is null))
              as settled
       from person_logins pl join logins l on l.business_id = pl.business_id and l.id = pl.login_id
      where pl.person_id = $1
      order by l.created_at, l.id`,
    [personId],
  );

/** A client's login accepted, which the provider then refuses as `taken`. */
async function takenAt(at: Placed): Promise<Provision> {
  const first = await acceptedAt(at);
  const provision = await provisionOf(first.invitationId);
  expect(await made(at, answering('taken'), provision.id)).toMatchObject({ faults: 0 });
  expect(await mappingOf(provision.login_id)).toEqual({ active: false });
  expect(await contactsOf(at)).not.toContain(at.personId);
  return provision;
}

describe.skipIf(noDatabase)('a client login the provider refused as taken, revoked', () => {
  it('ends that login, so its person is a contact again and can be given a login at another address', async () => {
    const at = await placed();
    await takenAt(at);
    expect(await revoked(at)).toBe('applied');
    expect(await endingsPerLogin(at.personId)).toEqual([{ endings: 1, settled: false }]);
    await settled(at);
    expect(await endingsPerLogin(at.personId)).toEqual([{ endings: 1, settled: true }]);
    expect(await contactsOf(at)).toContain(at.personId);

    // Corrected and invited again: the second login is made.
    expect(await cardAddress(at, addressFor('taken-again'))).toBe('applied');
    const second = await acceptedAt(at);
    const next = await provisionOf(second.invitationId);
    expect(await made(at, answering('made'), next.id)).toMatchObject({ settled: 1 });
    expect(await mappingOf(next.login_id)).toEqual({ active: true });
    expect(await contactsOf(at)).not.toContain(at.personId);

    // The second login revoked: each login holds one ending, and the person is listed again.
    expect(await revoked(at)).toBe('applied');
    await settled(at);
    expect(await endingsPerLogin(at.personId)).toEqual([
      { endings: 1, settled: true },
      { endings: 1, settled: true },
    ]);
    expect(await contactsOf(at)).toContain(at.personId);
  });

  it("names the taken login's ending in the revoke's answer", async () => {
    const at = await placed();
    const provision = await takenAt(at);
    const answer = await as(c.admin, 'client_login.revoke', { clientId: at.clientId });
    const endingIds = ('detail' in answer ? answer.detail['endingIds'] : undefined) as
      readonly string[] | undefined;
    expect(endingIds).toHaveLength(1);
    expect(
      await one('select login_id from access_endings where id = $1', [endingIds?.[0]]),
    ).toStrictEqual({ login_id: provision.login_id });
  });

  it('a taken answer arriving after the revoke leaves the one ending the revoke wrote', async () => {
    const at = await placed();
    const first = await acceptedAt(at);
    const provision = await provisionOf(first.invitationId);
    const [gate, asked] = [latch(), latch()];
    const inFlight: LoginProvider = {
      endSessions: done,
      deactivate: done,
      createUser: async () => {
        asked.open();
        await gate.opened;
        return { ok: true, value: 'taken' };
      },
    };
    const late = made(at, inFlight, provision.id);
    await asked.opened;
    expect(await revoked(at)).toBe('applied');
    gate.open();
    await late;
    expect(await mappingOf(provision.login_id)).toEqual({ active: false });
    await settled(at);
    expect(await endingsPerLogin(at.personId)).toEqual([{ endings: 1, settled: true }]);
    expect(await contactsOf(at)).toContain(at.personId);
  });
});
