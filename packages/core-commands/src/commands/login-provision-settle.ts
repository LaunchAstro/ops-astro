// SPDX-License-Identifier: AGPL-3.0-only
//
// #1734: the login an accepted invitation owes the provider
// (`login_provisions`, written by `invitation.accept`), made by the endings
// loop, the one hosted process holding the provider's admin key. The provider
// is asked to make the login under the subject the accept wrote, with the
// invitation's address; both are read through the row's login and
// invitation, never copied onto it. The call is never inside a database
// transaction.
//
// One row at a time, as C59's factor resets (`factor-reset-settle.ts`): a
// row is claimed just before its call, counting a try and stamping the claim
// on `updated_at`, and a claim skips a row another settle holds locked or
// claimed inside `claimSeconds`. The answer is stamped in a second
// transaction only while the row is still owed, so a late answer never
// changes a row another settle has stamped. Made is `done`; the address under
// another id is `held`, never retried and never mailed; a fault, a throw or a
// provider without the call leaves the row owed until its claim lapses.
//
// `held` is #1999 D3's refusal at provisioning: the address is already a
// login elsewhere, so this one can never sign in. In the stamp's own
// transaction, and only when that stamp moved the row from owed (a late
// `taken` after another settle stamped it changes nothing), the login's
// person mapping is switched off, which releases this business's hold on the
// address, and one audit event refuses `login.create` with
// `LOGIN_HELD_ELSEWHERE`, as the business's worker, naming the login alone,
// written by the envelope's one writer of a refused audit row.
//
// A login made with no password owes one link to set its first
// (`first_password_links`), in the stamp's own transaction and only when that
// stamp moved the row from owed: one row per provision, so a second settle, a
// replay or a late answer owes none, and none for a login an ending already
// names. The mail unit mails it (`broker-password-link.ts`).
//
// A login whose access has ended (an access ending names it) is never made
// afterwards. Each pass first cancels such a login's owed row unless a settle
// holds its claim, and no claim takes one. The ending may already have been
// settled against a provider that had no such user; so a make that answers
// `made` for an ended login, and a cancelled row that had been tried (its
// answer lost, so the user may exist), each reopen that login's ending, and
// the endings loop bans the user on its next pass.

import { payloadDigest } from '../../../core-digest/src/index.ts';
import type { BusinessId, Database, TenantQuery } from '../../../core-records/src/index.ts';
import type { LoginProvider, SettleReport } from './access-end.ts';
import type { ProviderAnswer } from './account-factor-provider.ts';
import { workerActor } from './conversation-lifecycle.ts';
import { writeRefusedAuditEvent } from './envelope.ts';
import { LOGIN_CREATE_OPERATION } from './invitation-accept.ts';

/** The provider's one call a settle makes; `LoginProvider` carries it beside C58's and C59's. */
export interface LoginMaker {
  /**
   * Make an accepted invitation's login under `subject`, our own id, with `email` confirmed.
   * `made` when the provider holds that user with that address (asked twice, still made); `taken`
   * when the address is another user's. Absent where no admin key is held: the row stays owed.
   */
  createUser?(subject: string, email: string): Promise<ProviderAnswer<'made' | 'taken'>>;
}

/** As C58's and C59's claims: longer than one provider call can take (two 5-second calls). */
export const LOGIN_PROVISION_CLAIM_SECONDS = 30;

interface Owed {
  readonly id: string;
  readonly subject: string;
  readonly address: string;
}

/** One pass over this business's owed logins (of `only`, when named), each claimed before its call. */
export async function settleLoginProvisions(
  database: Database,
  businessId: BusinessId,
  provider: LoginProvider,
  options: { readonly claimSeconds?: number; readonly only?: readonly string[] } = {},
): Promise<SettleReport> {
  const claimSeconds = options.claimSeconds ?? LOGIN_PROVISION_CLAIM_SECONDS;
  const tried: string[] = [];
  let settled = 0;
  let faults = 0;
  await cancelEnded(database, businessId, claimSeconds);
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- one row at a time, each claimed before its call
    const row = await claimNext(database, businessId, claimSeconds, options.only ?? null, tried);
    if (row === undefined) break;
    tried.push(row.id);
    // eslint-disable-next-line no-await-in-loop -- one row at a time, each its own call
    const answer = await made(provider, row);
    if (!answer.ok) {
      faults += 1;
      continue;
    }
    const state = answer.value === 'made' ? 'done' : 'held';
    // eslint-disable-next-line no-await-in-loop -- its stamp, before the next is claimed
    await database.withBusiness(businessId, async (tx) => {
      const [stamped] = await tx.query<{ login_id: string }>(
        `update public.login_provisions set state = $3, updated_at = clock_timestamp()
          where business_id = $1 and id = $2 and state = 'owed'
          returning login_id`,
        [businessId, row.id, state],
      );
      if (stamped !== undefined && state === 'held') await refuseHeld(tx, stamped.login_id);
      if (stamped !== undefined && state === 'done') await owePasswordLink(tx, row.id);
      if (state === 'done') await reopenEnding(tx, row.id);
    });
    if (state === 'done') settled += 1;
  }
  return {
    attempted: tried.length,
    settled,
    owed: await stillOwed(database, businessId, options.only),
    faults,
  };
}

/**
 * A login the provider refused for an address it holds under another id: its mapping off, as it
 * can never sign in, and the refusal audited once, naming the login alone.
 */
async function refuseHeld(tx: TenantQuery, loginId: string): Promise<void> {
  await tx.query(
    `update public.person_logins set active = false, deactivated_at = clock_timestamp()
      where business_id = $1 and login_id = $2 and active`,
    [tx.businessId, loginId],
  );
  await writeRefusedAuditEvent(tx, {
    actorId: await workerActor(tx),
    command: LOGIN_CREATE_OPERATION,
    operationId: `${LOGIN_CREATE_OPERATION}:${loginId}:held`,
    refusalCode: 'LOGIN_HELD_ELSEWHERE',
    subjectRecordId: loginId,
    payloadDigest: payloadDigest({ loginId }),
  });
}

/** The made login's one first-password link, unless an ending already names it. */
async function owePasswordLink(tx: TenantQuery, provisionId: string): Promise<void> {
  await tx.query(
    `insert into public.first_password_links (business_id, id, provision_id, login_id)
     select p.business_id, gen_random_uuid(), p.id, p.login_id
       from public.login_provisions p
      where p.business_id = $1 and p.id = $2
        and not exists (select 1 from public.access_endings e
                         where e.business_id = p.business_id and e.login_id = p.login_id)
     on conflict (business_id, provision_id) do nothing`,
    [tx.businessId, provisionId],
  );
}

const REOPEN = `update public.access_endings e
                   set sessions_ended_at = null, login_deactivated_at = null
                  where e.business_id = $1 and e.provider_steps_skipped is null`;

/** A made login's ending, if it has one, owed to the provider again: the user exists now. */
async function reopenEnding(tx: TenantQuery, provisionId: string): Promise<void> {
  await tx.query(
    `${REOPEN} and e.login_id = (select p.login_id from public.login_provisions p
                                  where p.business_id = $1 and p.id = $2)`,
    [tx.businessId, provisionId],
  );
}

/** Each owed row of an ended login no settle holds a claim on, cancelled; a tried one's ending reopened. */
async function cancelEnded(
  database: Database,
  businessId: BusinessId,
  claimSeconds: number,
): Promise<void> {
  await database.withBusiness(businessId, async (tx) => {
    await tx.query(
      `with cancelled as (
         update public.login_provisions p set state = 'cancelled', updated_at = clock_timestamp()
          where p.business_id = $1 and p.state = 'owed'
            and (p.tries = 0 or p.updated_at <= clock_timestamp() - make_interval(secs => $2))
            and exists (select 1 from public.access_endings e
                         where e.business_id = p.business_id and e.login_id = p.login_id)
          returning p.login_id, p.tries)
       ${REOPEN} and e.login_id in (select login_id from cancelled where tries > 0)`,
      [businessId, claimSeconds],
    );
  });
}

/** This business's rows (of `only`, when named) still owed: failed, or under another's claim. */
async function stillOwed(
  database: Database,
  businessId: BusinessId,
  only: readonly string[] | undefined,
): Promise<number> {
  const [row] = await database.withBusiness(
    businessId,
    async (tx) =>
      await tx.query<{ readonly owed: number }>(
        `select count(*)::int as owed from public.login_provisions
          where business_id = $1 and state = 'owed'
            and ($2::uuid[] is null or id = any($2::uuid[]))`,
        [businessId, only ?? null],
      ),
  );
  return row?.owed ?? 0;
}

/**
 * The next owed row no other settle holds, claimed; none when nothing is left. The claim's
 * clock is read in the locking statement itself, after any wait.
 */
async function claimNext(
  database: Database,
  businessId: BusinessId,
  claimSeconds: number,
  only: readonly string[] | null,
  tried: readonly string[],
): Promise<Owed | undefined> {
  const [row] = await database.withBusiness(
    businessId,
    async (tx) =>
      await tx.query<Owed>(
        `update public.login_provisions p
            set tries = p.tries + 1, updated_at = clock_timestamp()
           from public.logins l, public.invitations i
          where p.id = (
                  select o.id from public.login_provisions o
                   where o.business_id = $1 and o.state = 'owed'
                     and (o.tries = 0
                          or o.updated_at <= clock_timestamp() - make_interval(secs => $2))
                     and ($3::uuid[] is null or o.id = any($3::uuid[]))
                     and o.id <> all($4::uuid[])
                     and not exists (select 1 from public.access_endings e
                                      where e.business_id = o.business_id and e.login_id = o.login_id)
                   order by o.created_at, o.id
                   limit 1
                   for update skip locked)
            and p.business_id = $1
            and l.business_id = p.business_id and l.id = p.login_id
            and i.business_id = p.business_id and i.id = p.invitation_id
          returning p.id, l.subject, i.address`,
        [businessId, claimSeconds, only, tried],
      ),
  );
  return row;
}

/** The provider's make. An adapter without one, or a throw, is a fault by its kind, never its words. */
async function made(provider: LoginProvider, row: Owed): Promise<ProviderAnswer<'made' | 'taken'>> {
  if (provider.createUser === undefined) return { ok: false, fault: 'unreachable' };
  try {
    return await provider.createUser(row.subject, row.address);
  } catch {
    return { ok: false, fault: 'unreachable' };
  }
}
