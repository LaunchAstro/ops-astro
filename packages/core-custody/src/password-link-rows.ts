// SPDX-License-Identifier: AGPL-3.0-only
//
// The rows a first-password link's send reads and writes
// (`broker-password-link.ts`): when a link is live and when it is owed, as
// SQL over a link aliased `f`, and an attempt's observation.

import { NOTHING_SENT } from './email-class.ts';
import { GATE_LETS_SEND } from './invitation-rows.ts';
import type { TenantQuery } from '../../core-records/src/index.ts';

/** Failures that prove nothing went, a send not admitted for its login included. */
export const UNSENT: readonly string[] = [...NOTHING_SENT, 'not_live'];

/**
 * True of a link aliased `f` that may still be mailed: no access ending names its login (done,
 * reopened or skipped alike), its mapping is active, and the gate lets its invitation's mail go.
 */
export const LIVE: string = `not exists (select 1 from public.access_endings e
                     where e.business_id = f.business_id and e.login_id = f.login_id)
  and exists (select 1 from public.person_logins pl
               where pl.business_id = f.business_id and pl.login_id = f.login_id and pl.active)
  and exists (select 1 from public.login_provisions p
                join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
               where p.business_id = f.business_id and p.id = f.provision_id and ${GATE_LETS_SEND})`;

/**
 * True of a link aliased `f` none of whose tokens may have been mailed, with room for one more:
 * each token's last observation is a failure in `$2`. A token with none counts as maybe sent.
 * None is owed once a reset token of the login was spent: a password was set, or tried, by it.
 */
export const OWED: string = `f.completed_at is null and not exists (select 1 from public.password_reset_tokens r
                     where r.business_id = f.business_id and r.login_id = f.login_id
                       and r.link_id is null and r.spent_at is not null)
  and (select count(*) from public.password_reset_tokens t
               where t.business_id = f.business_id and t.link_id = f.id and t.link_generation = f.generation) < $3
  and not exists (
    select 1 from public.password_reset_tokens t
     where t.business_id = f.business_id and t.link_id = f.id and t.link_generation = f.generation
       and coalesce((select a.state = 'failed' and a.evidence = any($2::text[])
                       from public.first_password_link_attempts a
                      where a.business_id = t.business_id and a.token_id = t.id
                      order by a.observed_seq desc limit 1), false) is not true)`;

/** One observation, stamped when it is written, as an invitation's are. */
export async function recordAttempt(
  tx: TenantQuery,
  tokenId: string,
  seen: { readonly state: string; readonly evidence?: string | null },
): Promise<string> {
  const [row] = await tx.query<{ id: string }>(
    `insert into public.first_password_link_attempts
       (business_id, id, token_id, state, evidence, observed_at)
     values ($1, gen_random_uuid(), $2, $3, $4, clock_timestamp()) returning id`,
    [tx.businessId, tokenId, seen.state, seen.evidence ?? null],
  );
  return row?.id ?? '';
}

/** How many tokens one link may be minted, each after a mail that provably never left. */
export const PASSWORD_LINK_TOKENS_MOST = 5;
