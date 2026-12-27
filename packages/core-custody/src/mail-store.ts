// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type { BusinessId, Database, TenantQuery } from '../../core-records/src/index.ts';
import type { MailJob } from './mail-authority.ts';
import { MAIL_UNCERTAIN_MS } from './mail-retry.ts';

export interface MailPassLease {
  readonly id: string;
  readonly mode: 'owner_test' | 'live';
  readonly classes: readonly string[];
  readonly cursor: string | null;
}

/** Nonblocking, installation-wide admission. A trigger credential cannot advance the cadence. */
export async function acquireMailPass(
  database: Database,
  business: BusinessId,
  deadline: number,
): Promise<MailPassLease | undefined> {
  return await database.withBusiness(
    business,
    async (tx) => {
      const held = await tx.query(
        'select singleton from ops.mail_control where singleton for update skip locked',
      );
      if (held.length === 0) return;
      const id = randomUUID();
      const [row] = await tx.query<{
        mode: 'owner_test' | 'live';
        release_classes: string[];
        cursor_business: string | null;
      }>(
        `update ops.mail_control set lease_id = $1, lease_until = clock_timestamp() + interval '60 seconds',
         next_pass_at = clock_timestamp() + interval '1 minute'
       where singleton and mode in ('owner_test', 'live') and next_pass_at <= clock_timestamp()
         and (lease_until is null or lease_until <= clock_timestamp())
       returning mode, release_classes, cursor_business`,
        [id],
      );
      return row === undefined
        ? undefined
        : { id, mode: row.mode, classes: row.release_classes, cursor: row.cursor_business };
    },
    { deadline },
  );
}

export async function finishMailPass(
  database: Database,
  business: BusinessId,
  lease: MailPassLease,
  cursor: BusinessId,
): Promise<void> {
  await database.withBusiness(
    business,
    async (tx) => {
      await tx.query(
        `update ops.mail_control set lease_until = clock_timestamp(), cursor_business = $2
      where singleton and lease_id = $1`,
        [lease.id, cursor],
      );
    },
    { deadline: Date.now() + 3000 },
  );
}

/** Retention applies even while sends are off. The gate lock precedes job locks throughout. */
export async function expireMailPayloads(tx: TenantQuery): Promise<void> {
  await tx.query('select singleton from ops.mail_control where singleton for update');
  await tx.query(
    `update ops.mail_jobs set state = case when uncertain_since is not null or state = 'dispatching' then 'held' else 'cancelled' end,
      ciphertext = null, needs_attention = true, updated_at = clock_timestamp()
    where business_id = $1 and state in ('pending', 'dispatching')
      and (expires_at <= clock_timestamp() or
        coalesce(uncertain_since, case when state = 'dispatching' then first_possible_at end)
          <= clock_timestamp() - interval '23 hours')`,
    [tx.businessId],
  );
}

/** Commit the possible dispatch BEFORE handing bytes to the network. A crash is then ambiguous. */
export async function claimMailJob(
  database: Database,
  business: BusinessId,
  lease: MailPassLease,
  deadline: number,
): Promise<MailJob | undefined> {
  return await database.withBusiness(
    business,
    async (tx) => {
      await tx.query('select singleton from ops.mail_control where singleton for update');
      const [control] = await tx.query<{
        mode: string;
        owner_test_job: string | null;
        release_classes: string[];
      }>(
        `select mode, owner_test_job, release_classes from ops.mail_control
        where singleton and lease_id = $1 and lease_until > clock_timestamp()
          and mode = $2 and (day_start <> (clock_timestamp() at time zone 'UTC')::date or day_reserved < daily_limit)`,
        [lease.id, lease.mode],
      );
      if (control === undefined) return;
      const [job] = await tx.query<MailJob>(
        `select * from ops.mail_jobs where business_id = $1 and state in ('pending', 'dispatching')
        and next_at <= clock_timestamp() and expires_at > clock_timestamp()
        and (case when $2 = 'owner_test' then kind = 'owner_test' and id = $3::uuid
             else kind <> 'owner_test' and recipient_class = any($4::text[]) end)
        order by next_at, case when kind in ('invitation', 'password', 'recovery') then 0 else 1 end, id
        limit 1 for update skip locked`,
        [business, control.mode, control.owner_test_job, control.release_classes],
      );
      if (job === undefined) return;
      const uncertain =
        job.uncertain_since ?? (job.state === 'dispatching' ? job.first_possible_at : null);
      if (
        uncertain !== null &&
        (job.kind === 'owner_test' || uncertain.getTime() + MAIL_UNCERTAIN_MS <= Date.now())
      ) {
        await tx.query(
          `update ops.mail_jobs set state = 'held', ciphertext = null, needs_attention = true,
        updated_at = clock_timestamp() where business_id = $1 and id = $2`,
          [business, job.id],
        );
        return;
      }
      return await markDispatching(tx, job, uncertain);
    },
    { deadline },
  );
}

async function markDispatching(
  tx: TenantQuery,
  job: MailJob,
  uncertain: Date | null,
): Promise<MailJob | undefined> {
  await tx.query(`update ops.mail_control set
      day_reserved = case when day_start = (clock_timestamp() at time zone 'UTC')::date then day_reserved + 1 else 1 end,
      day_start = (clock_timestamp() at time zone 'UTC')::date where singleton`);
  const [claimed] = await tx.query<MailJob>(
    `update ops.mail_jobs set state = 'dispatching', attempts = attempts + 1, generation = generation + 1,
         first_possible_at = coalesce(first_possible_at, clock_timestamp()), uncertain_since = $3,
         next_at = clock_timestamp() + interval '1 minute', updated_at = clock_timestamp()
       where business_id = $1 and id = $2 returning *`,
    [tx.businessId, job.id, uncertain],
  );
  return claimed;
}
