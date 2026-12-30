// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- each case keeps its steps in one place */
//
// `client_login.get` names a contact whose earlier login at this client is still being ended, from
// the revoke until the endings loop has let its address go, and says whether the card still has
// that address. It never names one whose steps were skipped as shared, an address, or a login of
// another client or business. Every name and address is made up.

import { describe, expect, it } from 'vitest';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { enrol as enrolPerson } from '../commands/fixture.ts';
import {
  addressFor,
  c,
  codeOf,
  inviteLogin,
  newClient,
  noDatabase,
  ownerOf,
  placed,
  readAs,
  shareAt,
  useClientLoginWorld,
  w,
  type Placed,
} from './c39-c-world.ts';
import { acceptedAt, cardAddress, revoked } from './c39-c-reinvite-world.ts';
import {
  endedAndSettled,
  mappingOf,
  pass,
  provisionOf,
  settleEndings,
  useProviderStandIn,
} from './client-login-address-release-world.ts';

useClientLoginWorld();
useProviderStandIn();

type At = Pick<Placed, 'business' | 'clientId'>;

const read = async (at: At): Promise<CommandResult> =>
  await readAs(ownerOf(at.business), at.business, 'client_login.get', { clientId: at.clientId });

/** The read's login: its state, and what it says is still being ended. */
async function shown(at: At): Promise<{ readonly state: unknown; readonly ending: unknown }> {
  const answer = await read(at);
  expect(codeOf(answer)).toBe('applied');
  const { login } = answer as unknown as { readonly login: Readonly<Record<string, unknown>> };
  return { state: login['state'], ending: login['ending'] };
}

describe.skipIf(noDatabase)('a client login still being ended, as the read tells it', () => {
  it('is named from the revoke until its address is let go, on every read, and never after', async () => {
    const at = await placed();
    await acceptedAt(at);
    await pass();
    expect(await shown(at)).toEqual({ state: 'active', ending: undefined });

    expect(await revoked(at)).toBe('applied');
    const waiting = { state: 'none', ending: [{ personId: at.personId, sameAddress: true }] };
    expect(await shown(at)).toEqual(waiting);
    expect(await shown(at)).toEqual(waiting);
    expect(JSON.stringify(await read(at))).not.toContain(at.address);

    // Settled, its address not yet let go: Give login there is still refused.
    await settleEndings(at);
    expect(await shown(at)).toEqual(waiting);
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('LOGIN_HELD_ELSEWHERE');

    expect(await pass()).toMatchObject({ faults: 0 });
    expect(await shown(at)).toEqual({ state: 'none', ending: undefined });
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
  });

  it('with another address on the card a login can be given, and the earlier one is still named', async () => {
    const at = await placed();
    await endedAndSettled(at);
    expect(await cardAddress(at, addressFor('moved'))).toBe('applied');
    const ending = [{ personId: at.personId, sameAddress: false }];
    expect(await shown(at)).toEqual({ state: 'none', ending });
    expect(codeOf(await inviteLogin(c.admin, at))).toBe('applied');
    expect(await shown(at)).toEqual({ state: 'pending', ending });
  });

  it('a login whose steps were skipped as shared keeps its address, and is not said to be ending', async () => {
    const at = await placed();
    const { invitationId } = await acceptedAt(at);
    await pass();
    expect(await revoked(at)).toBe('applied');
    await settleEndings(at, async () => await Promise.resolve(true));
    await pass();
    const { login_id: loginId } = await provisionOf(invitationId);
    expect(await mappingOf(loginId)).toEqual({ active: true });
    expect(await shown(at)).toEqual({ state: 'none', ending: undefined });
  });

  it('is told at its own client alone: not at a neighbour, nor to its reader, nor to another business', async () => {
    const at = await placed();
    await endedAndSettled(at);
    const neighbour = await placed();
    expect(await shown(neighbour)).toEqual({ state: 'none', ending: undefined });

    // The same person is a contact of a second client, whose login never was theirs.
    const second = await newClient();
    await w.db.admin.execute(
      `insert into public.record_links
         (business_id, id, link_type, from_record_id, to_record_id, is_main)
       select business_id, gen_random_uuid(), link_type, $2, to_record_id, false
         from public.record_links
        where business_id = $1 and from_record_id = $3 and to_record_id = $4`,
      [at.business, second, at.clientId, at.personId],
    );
    expect(await shown({ business: at.business, clientId: second })).toEqual({
      state: 'none',
      ending: undefined,
    });

    const lead = await enrolPerson(w.db.app, w.alpha, 'Kit Client Lead');
    await shareAt(lead, neighbour.clientId);
    const ask = { clientId: at.clientId };
    const crossed = await readAs(lead, w.alpha, 'client_login.get', ask);
    expect(codeOf(crossed)).toBe('SCOPE_NOT_GRANTED');
    const foreign = await readAs(c.bravoAdmin, w.bravo, 'client_login.get', ask);
    expect(codeOf(foreign)).toBe('NOT_FOUND');
    for (const answer of [crossed, foreign]) {
      expect(JSON.stringify(answer)).not.toContain(at.personId);
      expect(JSON.stringify(answer)).not.toContain('ending');
    }
  });
});
