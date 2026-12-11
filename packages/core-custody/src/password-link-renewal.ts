// SPDX-License-Identifier: AGPL-3.0-only
import { lockLoginFactors, type TenantQuery } from '../../core-records/src/index.ts';
import { LIVE, UNSENT } from './password-link-rows.ts';

// These are catalogue constants, never caller input.
const UNSENT_SQL = UNSENT.map((value) => `'${value.replaceAll("'", "''")}'`).join(',');

/** A link aliased f may be renewed only by an explicit, authorised resend. */
export const PASSWORD_LINK_RENEWABLE: string = `${LIVE} and f.completed_at is null and coalesce((
  select (t.spent_at is null and t.expires_at <= clock_timestamp())
      or (t.spent_at < clock_timestamp() - interval '6 minutes')
      or (t.spent_at is null and coalesce((
        select (a.state = 'asked' or (a.state = 'failed' and not coalesce(a.evidence = any(array[${UNSENT_SQL}]::text[]), false)))
          and a.observed_at < clock_timestamp() - interval '1 minute'
          from public.first_password_link_attempts a
         where a.business_id = t.business_id and a.token_id = t.id
         order by a.observed_seq desc limit 1), false))
    from public.password_reset_tokens t
   where t.business_id = f.business_id and t.link_id = f.id and t.link_generation = f.generation
   order by t.created_at desc, t.id desc limit 1), false)`;

/** The command already holds its access, address and invitation locks and rate allowance. */
export async function renewPasswordLink(tx: TenantQuery, invitationId: string): Promise<boolean> {
  const [link] = await tx.query<{ id: string; subject: string }>(
    `select f.id, l.subject from public.first_password_links f
       join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
       join public.logins l on l.business_id = f.business_id and l.id = f.login_id
      where f.business_id = $1 and p.invitation_id = $2 and p.state = 'done' for update of p`,
    [tx.businessId, invitationId],
  );
  if (link === undefined) return false;
  await lockLoginFactors(tx, link.subject);
  const [eligible] = await tx.query<{ allowed: boolean }>(
    `select ${PASSWORD_LINK_RENEWABLE} as allowed from public.first_password_links f
      where f.business_id = $1 and f.id = $2`,
    [tx.businessId, link.id],
  );
  if (eligible?.allowed !== true) return false;
  await tx.query(
    `update public.password_reset_tokens set spent_at = clock_timestamp()
    where business_id = $1 and link_id = $2 and spent_at is null`,
    [tx.businessId, link.id],
  );
  await tx.query(
    `update public.first_password_links set generation = generation + 1
    where business_id = $1 and id = $2`,
    [tx.businessId, link.id],
  );
  return true;
}
