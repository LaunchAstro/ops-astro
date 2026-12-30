// SPDX-License-Identifier: AGPL-3.0-only
//
// What `client_login.get` says of a client's earlier logins (#4120): which contacts have one whose
// ending is not finished. It is finished once every ending of the login is settled and the login
// has let its address go (`ended-address-release.ts`). A login whose steps were skipped as shared
// keeps its address for good, so nothing is said to be on its way there.
//
// Only this client's own invitations are read. A contact held back by a login of theirs at another
// client is not named, as the reader may hold the key at this client alone.

import type { TenantQuery } from '../../../core-records/src/index.ts';
import type { ClientLoginView } from '../../../core-wire/src/index.ts';
import { contactAddress } from '../commands/client-login-rows.ts';

type Endings = NonNullable<ClientLoginView['ending']>;

/** Read without a lock: a view, not a judgement. `holder` is who has the login or invitation now. */
export async function endingsOf(
  tx: TenantQuery,
  clientId: string,
  holder: string | null,
): Promise<Endings> {
  const rows = await tx.query<{ person_id: string; address: string; holds: boolean }>(
    `select o.person_id, o.address, o.holds
       from (select i.id, i.person_id, i.address,
                    exists (select 1 from public.person_logins pl
                             where pl.business_id = i.business_id and pl.login_id = lp.login_id
                               and pl.active) as holds,
                    bool_or(e.sessions_ended_at is null or e.login_deactivated_at is null) as owed,
                    bool_or(e.provider_steps_skipped is not null) as skipped
               from public.invitations i
               join public.login_provisions lp
                 on lp.business_id = i.business_id and lp.invitation_id = i.id
               join public.access_endings e
                 on e.business_id = lp.business_id and e.login_id = lp.login_id
              where i.business_id = $1 and i.client_id = $2 and i.state = 'accepted'
                and i.login_ended_at is not null
              group by i.business_id, i.id, i.person_id, i.address, lp.login_id) o
      where o.owed or (o.holds and not o.skipped)
      order by o.person_id, o.id`,
    [tx.businessId, clientId],
  );
  const ending = new Map<string, boolean>();
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop -- one contact at a time, seldom more than one
    const card = await contactAddress(tx, clientId, row.person_id);
    // Someone no longer on this client's cards is not named.
    if (card !== undefined || row.person_id === holder) {
      const same = row.holds && card === row.address;
      ending.set(row.person_id, same || ending.get(row.person_id) === true);
    }
  }
  return [...ending].map(([personId, sameAddress]) => ({ personId, sameAddress }));
}
