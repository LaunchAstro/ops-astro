// SPDX-License-Identifier: AGPL-3.0-only
import type { AdminConnection } from '../../packages/core-records/src/index.ts';
import { addressReleaseOwed } from '../../packages/core-commands/src/commands/ended-address-release.ts';
import type { AuthAdminClient } from '../api/auth-admin-client.ts';
import type { AdminJob } from '../auth-admin/protocol.ts';
import type { PassCount } from './pass.ts';

/** The scheduler only discovers recorded jobs. The Edge Function re-reads and settles each. */
export async function retryHostedJobs(
  admin: AdminConnection,
  call: AuthAdminClient,
): Promise<PassCount> {
  const jobs = await admin.execute<{ job: AdminJob; business_id: string; id: string }>(`
    select 'ban' as job, e.business_id, e.id from public.access_endings e
      join public.logins l on l.business_id = e.business_id and l.id = e.login_id
     where e.sessions_ended_at is null or e.login_deactivated_at is null or (${addressReleaseOwed('l')})
    union all select 'factor', business_id, id from public.factor_resets where done_at is null
    union all select 'provision', business_id, id from public.login_provisions where state = 'owed'
    order by job, business_id, id`);
  let faults = 0;
  for (const row of jobs) {
    // eslint-disable-next-line no-await-in-loop -- bound load to one recorded job at a time
    const answer = await call({ job: row.job, business: row.business_id, id: row.id });
    if (!answer.ok) faults += 1;
  }
  return { owed: faults, faults };
}
