// SPDX-License-Identifier: AGPL-3.0-only
//
// An ended client login's address given up, so its person can be given a
// login again at the same address. Until then the ended login's mapping stays
// active and holds the address (`heldHere` here, the held-elsewhere lookup in
// every other business, the team invitation's check), as the provider's user
// for it does.
//
// The key holder does it in two steps, provider first, never inside a database
// transaction:
//
// 1. The provider's user under the login's subject is kept, banned, at an
//    address of its own that no one can hold (`releaseAddress`, `logins-release.ts`).
//    A user the provider names gone is made again there, banned, so a make of
//    that subject still on its way (its claim lapsed and its row cancelled, or
//    its answer lost) can never take the old address afterwards: the provider
//    holds one user per id. A fault, a throw or a provider without the call
//    leaves the address held and counts a fault.
// 2. The mapping's row is taken, then the login's endings are held against a
//    reopen, and only then is the mapping switched off by a statement that
//    reads again everything that made it owed. That statement starts after
//    both waits, so an ending reopened meanwhile (a late make's answer) is
//    seen and keeps the mapping on until a later pass; one reopened after the
//    commit finds the provider's user already moved, and is banned again.
//
// Owed: a client login (its accepted invitation names a client) with an
// access ending here, every ending of it settled with the provider and none
// skipped as shared (a subject live in another business is never moved), no
// make of it still owed, and its mapping still active. A teammate's ended
// login is never let go. A late make's answer after the release reopens the
// ending, which the loop bans again; the mapping stays off, as the provider's
// user under that subject holds only its own address. Login resolution reads
// the login's ending before its mapping, so its bearer stays
// `AUTH_ACCESS_ENDED`; the contacts rule reads mappings whatever their
// `active`, so nothing changes there.

import type { BusinessId, Database, TenantQuery } from '../../../core-records/src/index.ts';
import type { LoginProvider, SettleReport } from './access-end.ts';
import type { ProviderAnswer } from './account-factor-provider.ts';

/** The provider's call a release makes; `LoginProvider` carries it beside the others. */
export interface AddressReleaser {
  /**
   * Give an ended login's address up: the provider's user under `subject` is kept, banned, at an
   * address of its own that no one can hold. Absent where no admin key is held: then nothing is
   * sent and the address stays held.
   */
  releaseAddress?(subject: string): Promise<ProviderAnswer<void>>;
}

/** How long the mapping's update waits for its row before it gives up, a fault, still owed. */
export const ADDRESS_RELEASE_LOCK_WAIT_MS = 5000;

/**
 * Whether the login `l` (a `public.logins` row alias) owes its address's release: read the same way
 * when the loop finds a business, when a pass lists its logins, and in the update itself.
 */
export function addressReleaseOwed(l: string): string {
  return `exists (select 1 from public.person_logins pl
                   where pl.business_id = ${l}.business_id and pl.login_id = ${l}.id and pl.active)
      and exists (select 1 from public.access_endings e
                   where e.business_id = ${l}.business_id and e.login_id = ${l}.id)
      and not exists (select 1 from public.access_endings e
                       where e.business_id = ${l}.business_id and e.login_id = ${l}.id
                         and (e.sessions_ended_at is null or e.login_deactivated_at is null
                              or e.provider_steps_skipped is not null))
      and exists (select 1 from public.login_provisions p
                    join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
                   where p.business_id = ${l}.business_id and p.login_id = ${l}.id
                     and i.client_id is not null)
      and not exists (select 1 from public.login_provisions p
                       where p.business_id = ${l}.business_id and p.login_id = ${l}.id
                         and p.state = 'owed')`;
}

interface Owed {
  readonly login_id: string;
  readonly subject: string;
}

/** One pass over this business's ended client logins whose address is still held. */
export async function releaseEndedAddresses(
  database: Database,
  businessId: BusinessId,
  provider: LoginProvider,
  options: { readonly lockWaitMs?: number; readonly only?: readonly string[] } = {},
): Promise<SettleReport> {
  const lockWaitMs = options.lockWaitMs ?? ADDRESS_RELEASE_LOCK_WAIT_MS;
  const owed = await database.withBusiness(
    businessId,
    async (tx) => await owedHere(tx, options.only),
  );
  let settled = 0;
  let faults = 0;
  for (const row of owed) {
    // eslint-disable-next-line no-await-in-loop -- one login at a time, its call before its update
    const answer = await asked(provider, row.subject);
    if (!answer.ok) {
      faults += 1;
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop -- its update, before the next is asked
      if (await switchedOff(database, businessId, row.login_id, lockWaitMs)) settled += 1;
    } catch (cause) {
      // The mapping's row not taken in time rolls back: still owed, a fault.
      if ((cause as { readonly code?: unknown }).code !== '55P03') throw cause;
      faults += 1;
    }
  }
  const left = await database.withBusiness(
    businessId,
    async (tx) => await owedHere(tx, options.only),
  );
  return { attempted: owed.length, settled, owed: left.length, faults };
}

async function owedHere(tx: TenantQuery, only?: readonly string[]): Promise<readonly Owed[]> {
  return await tx.query<Owed>(
    `select l.id as login_id, l.subject from public.logins l
      where l.business_id = $1 and ($2::uuid[] is null or l.id = any($2::uuid[])) and ${addressReleaseOwed('l')}
      order by l.id`,
    [tx.businessId, only === undefined ? null : [...only]],
  );
}

/**
 * The mapping off, only while the login still owes its release; whether it was switched off. The
 * rows are taken first, each in a statement of its own: a statement that waits for a row reads
 * every other table as it stood before the wait.
 */
async function switchedOff(
  database: Database,
  businessId: BusinessId,
  loginId: string,
  lockWaitMs: number,
): Promise<boolean> {
  return await database.withBusiness(businessId, async (tx) => {
    await tx.query(`select set_config('lock_timeout', $1, true)`, [`${String(lockWaitMs)}ms`]);
    const mapping = await tx.query(
      `select 1 from public.person_logins
        where business_id = $1 and login_id = $2 and active for update`,
      [businessId, loginId],
    );
    if (mapping.length === 0) return false;
    // A reopen (an update of these rows) waits for this commit, or has committed and is read below.
    await tx.query(
      `select 1 from public.access_endings where business_id = $1 and login_id = $2 for share`,
      [businessId, loginId],
    );
    const off = await tx.query<{ id: string }>(
      `update public.person_logins m set active = false, deactivated_at = clock_timestamp()
         from public.logins l
        where m.business_id = $1 and m.login_id = $2 and m.active
          and l.business_id = m.business_id and l.id = m.login_id
          and ${addressReleaseOwed('l')}
        returning m.id`,
      [businessId, loginId],
    );
    return off.length > 0;
  });
}

/** The provider's release. An adapter without one, or a throw, is a fault by its kind. */
async function asked(provider: LoginProvider, subject: string): Promise<ProviderAnswer<void>> {
  if (provider.releaseAddress === undefined) return { ok: false, fault: 'unreachable' };
  try {
    return await provider.releaseAddress(subject);
  } catch {
    return { ok: false, fault: 'unreachable' };
  }
}
