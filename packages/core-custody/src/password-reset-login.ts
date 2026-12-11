// SPDX-License-Identifier: AGPL-3.0-only
import {
  NO_ASSURANCE,
  isStaff,
  standingOf,
  type TenantQuery,
} from '../../core-records/src/index.ts';

export interface ResetLogin {
  readonly id: string;
  readonly subject: string;
  readonly address: string;
}

/** An invitation binds its address to the login. Older logins use their confirmed identifier. */
const ADDRESSES = `select l.id, l.subject, i.address
  from public.logins l
  join public.login_provisions p on p.business_id = l.business_id and p.login_id = l.id
  join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
  where l.business_id = $1 and l.provider = 'supabase' and p.state = 'done'
  union
  select l.id, l.subject, p.value as address from public.logins l
  join public.person_logins m on m.business_id = l.business_id and m.login_id = l.id and m.active
  join public.person_identifiers p on p.business_id = m.business_id and p.person_id = m.person_id
  where l.business_id = $1 and l.provider = 'supabase' and p.kind = 'email' and p.review_state = 'confirmed' and p.retired_at is null
    and (select count(distinct lower(btrim(v.value))) from public.person_identifiers v
      where v.business_id = m.business_id and v.person_id = m.person_id and v.kind = 'email'
        and v.review_state = 'confirmed' and v.retired_at is null) = 1
    and not exists (select 1 from public.login_provisions provision
      where provision.business_id = l.business_id and provision.login_id = l.id)`;

export async function resetLoginsAt(
  tx: TenantQuery,
  email: string,
): Promise<readonly ResetLogin[]> {
  return await tx.query<ResetLogin>(
    `select distinct a.id, a.subject, a.address from (${ADDRESSES}) a
      where lower(btrim(a.address)) = lower(btrim($2))
        and exists (select 1 from public.person_logins m
          where m.business_id = $1 and m.login_id = a.id and m.active)
        and not exists (select 1 from public.access_endings e
          where e.business_id = $1 and e.login_id = a.id)
      order by a.id limit 2`,
    [tx.businessId, email],
  );
}

/** The normal login door also refuses disabled people, lost memberships and authenticators. */
export async function resetLoginAdmitted(tx: TenantQuery, login: ResetLogin): Promise<boolean> {
  const standing = await standingOf(
    tx,
    {
      provider: 'supabase',
      subject: login.subject,
      assurance: NO_ASSURANCE,
    },
    'required',
  );
  if ('refused' in standing || standing.loginId !== login.id) return false;
  if (await isStaff(tx, standing.personId)) return true;
  const [gate] = await tx.query<{ allowed: boolean }>(
    `select mode = 'made-up' or (mode = 'real' and cardinality(open_items) = 0) as allowed
       from public.first_client_readiness()`,
  );
  return gate?.allowed === true;
}

export async function resetMailDetails(
  tx: TenantQuery,
  loginId: string | null,
  tokenId: string | null,
): Promise<{ address: string; expires: Date; recipientClass: 'staff' | 'client' } | undefined> {
  const [row] = await tx.query<{ address: string; expires: Date; person_id: string }>(
    `select r.address, t.expires_at as expires, m.person_id from public.password_reset_requests r
     join public.password_reset_tokens t on t.business_id = r.business_id and t.id = r.token_id and t.login_id = r.login_id
     join public.person_logins m on m.business_id = r.business_id and m.login_id = r.login_id and m.active
     where r.business_id = $1 and r.login_id = $2 and t.id = $3 and t.spent_at is null
       and t.link_id is null and t.expires_at > clock_timestamp()`,
    [tx.businessId, loginId, tokenId],
  );
  if (row === undefined) return undefined;
  return { ...row, recipientClass: (await isStaff(tx, row.person_id)) ? 'staff' : 'client' };
}
