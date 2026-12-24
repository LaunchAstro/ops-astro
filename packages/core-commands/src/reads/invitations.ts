// SPDX-License-Identifier: AGPL-3.0-only
//
// `invitation.list` (C39-T): the business's team invitations for Settings ▸
// Access, under `access:share` on the business (its `COMMAND_SURFACE` row),
// never an agent's. The statement is bound to the tenant query's business, so
// another business's invitation is never listed or counted.
//
// A pending invitation whose lifetime has passed is answered `expired` before
// the worker ends it (`invitation-expiry.ts`), judged on the clock when the
// list is read, not at its transaction's start, which may precede a wait. `sentAt` is the last delivery
// the provider took. The enrolment tokens are never read: nothing here can
// carry a token or its hash. A client's invitation is not the team's and is
// not listed: `client_login.get` reads it, at its client.
//
// An invitation that ended longer ago than the business's own
// `retention_window_days` is left out, so a person's name and address are not
// shown for as long as the row exists (#1012). It is left out of the answer
// alone: nothing is deleted. A pending one is always listed, and so is one
// whose password link can still be renewed, which is acted on from this list.
// A business with no such setting to read has every invitation listed.

import { readBusinessSetting, type TenantQuery } from '../../../core-records/src/index.ts';
import type { InvitationListResult } from '../../../core-wire/src/index.ts';
import { PASSWORD_LINK_RENEWABLE } from '../../../core-custody/src/index.ts';

/** A time as the driver hands it back: a `Date`, or its text. */
type Time = Date | string;

type Row = Omit<
  InvitationListResult['invitations'][number],
  'createdAt' | 'expiresAt' | 'sentAt'
> & {
  readonly createdAt: Time;
  readonly expiresAt: Time;
  readonly sentAt: Time | null;
};

const iso = (time: Time): string => new Date(time).toISOString();

export async function listInvitations(tx: TenantQuery): Promise<InvitationListResult> {
  const window = (await readBusinessSetting(tx, 'retention_window_days'))?.value;
  const rows = await tx.query<Row>(
    `select i.id as "invitationId", p.display_name as name, i.address, i.role_key as role,
            case when i.state = 'pending' and i.expires_at <= clock_timestamp() then 'expired'
                 else i.state end as state,
            i.created_at as "createdAt", i.expires_at as "expiresAt",
            link.renewable as "canRenewPassword",
            (select max(a.observed_at) from public.invitation_delivery_attempts a
              where a.business_id = i.business_id and a.invitation_id = i.id
                and a.state in ('accepted', 'delivered')) as "sentAt"
       from public.invitations i
       join public.people p on p.business_id = i.business_id and p.id = i.person_id
      cross join lateral (
        select exists (select 1 from public.first_password_links f
          join public.login_provisions lp on lp.business_id = f.business_id and lp.id = f.provision_id
          where f.business_id = i.business_id and lp.invitation_id = i.id
            and ${PASSWORD_LINK_RENEWABLE}) as renewable) link
      where i.business_id = $1 and i.client_id is null
        and (i.ended_at is null or link.renewable or $2::numeric is null
             or extract(epoch from clock_timestamp() - i.ended_at) <= $2::numeric * 86400)
      order by i.created_at desc, i.id`,
    [tx.businessId, typeof window === 'number' ? window : null],
  );
  return {
    ok: true,
    invitations: rows.map((row) => view(row)),
  };
}

function view(row: Row): InvitationListResult['invitations'][number] {
  return {
    invitationId: row.invitationId,
    name: row.name,
    address: row.address,
    role: row.role,
    state: row.state,
    createdAt: iso(row.createdAt),
    sentAt: row.sentAt === null ? null : iso(row.sentAt),
    expiresAt: iso(row.expiresAt),
    ...(row.canRenewPassword === true ? { canRenewPassword: true } : {}),
  };
}
