// SPDX-License-Identifier: AGPL-3.0-only
import {
  isBusinessId,
  type AdminConnection,
  type BusinessId,
  type Database,
} from '../../packages/core-records/src/index.ts';
import { addressReleaseOwed } from '../../packages/core-commands/src/commands/ended-address-release.ts';
import type { AuthAdminClient } from '../api/auth-admin-client.ts';
import type { AdminJob } from '../auth-admin/protocol.ts';
import type { PassCount } from './pass.ts';

interface Job {
  readonly job: AdminJob;
  readonly business_id: string;
  readonly id: string;
}

/** One business's recorded jobs. Each table's own row security holds the read to that business too. */
const OWED = `
  select 'ban' as job, e.business_id, e.id from public.access_endings e
    join public.logins l on l.business_id = e.business_id and l.id = e.login_id
   where e.business_id = $1 and (e.sessions_ended_at is null or e.login_deactivated_at is null
         or (${addressReleaseOwed('l')}))
  union all select 'factor', business_id, id from public.factor_resets
   where business_id = $1 and done_at is null
  union all select 'provision', business_id, id from public.login_provisions
   where business_id = $1 and state = 'owed'`;

/**
 * Every business, read as the lookup identity (0046): ids and keys, nothing else. None at all is a
 * failed read, never an empty backlog, so the pass fails rather than say that nothing is owed.
 */
async function businessesOf(lookup: AdminConnection): Promise<readonly BusinessId[]> {
  const rows = await lookup.transaction(async (execute) => {
    await execute('set local role ops_astro_lookup');
    return await execute<{ readonly id: string }>('select id from public.businesses order by id');
  });
  const ids = rows.map((row) => row.id).filter((id) => isBusinessId(id));
  if (ids.length === 0 || ids.length !== rows.length) throw new Error('No businesses were read.');
  return ids;
}

/** The hosted pass's count, with how many businesses it asked, so that none is seen in its line. */
export interface HostedPassCount extends PassCount {
  readonly businesses: number;
}

/** Each business's jobs, on the application login inside it; one that can't be asked is counted. */
async function recordedJobs(
  database: Database,
  businesses: readonly BusinessId[],
): Promise<{ readonly jobs: Job[]; readonly unasked: number }> {
  const jobs: Job[] = [];
  let unasked = 0;
  for (const business of businesses) {
    try {
      // eslint-disable-next-line no-await-in-loop -- one business at a time, each under its own tenancy
      const owed = await database.withBusiness(
        business,
        async (tx) => await tx.query<Job>(OWED, [tx.businessId]),
      );
      jobs.push(...owed);
    } catch {
      unasked += 1;
    }
  }
  return { jobs, unasked };
}

/** Where a job stands in the one order over every business: bans, factors, provisions. */
const place = (row: Job): string => `${row.job} ${row.business_id} ${row.id}`;

/**
 * The scheduler only discovers recorded jobs. The Edge Function re-reads and settles each. It holds
 * no owner's login: the businesses come from the lookup login, and each one's jobs from the
 * application login inside that business. Every business is asked before the first call, and the
 * calls keep one order across them, bans before provisions: an address one business gives up is
 * free before another's login is made at it, which would otherwise be held for good. So while a
 * business can't be asked, a fault of the pass, the others' bans and factors go on and every
 * provision waits, still owed.
 */
export async function retryHostedJobs(
  lookup: AdminConnection,
  database: Database,
  call: AuthAdminClient,
): Promise<HostedPassCount> {
  const businesses = await businessesOf(lookup);
  const { jobs, unasked } = await recordedJobs(database, businesses);
  jobs.sort((a, b) => (place(a) < place(b) ? -1 : 1));
  let faults = unasked;
  let waiting = 0;
  for (const row of jobs) {
    if (unasked > 0 && row.job === 'provision') {
      waiting += 1;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop -- bound load to one recorded job at a time
    const answer = await call({ job: row.job, business: row.business_id, id: row.id });
    if (!answer.ok) faults += 1;
  }
  return { owed: faults + waiting, faults, businesses: businesses.length - unasked };
}
