// SPDX-License-Identifier: AGPL-3.0-only
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { mailWaiting } from './cloud-mail-waiting.ts';

/** Counts include intent still waiting in the domain tables while preparation is off. */
export async function cloudMailStatus(admin: AdminConnection): Promise<unknown> {
  return await admin.transaction(
    async (query) => {
      await query('set transaction read only');
      return {
        control: await query(
          `select mode, release_classes, owner_test_job is not null as test_reserved,
        lease_until > clock_timestamp() as in_flight, day_reserved, daily_limit from ops.mail_control`,
        ),
        queues: await query(`select recipient_class, kind, state, count(*)::int as messages,
        floor(extract(epoch from clock_timestamp() - min(created_at)) / 60)::int as oldest_minutes,
        count(*) filter (where needs_attention)::int as needs_attention
        from ops.mail_jobs group by recipient_class, kind, state order by recipient_class, kind, state`),
        waiting: await mailWaiting(query),
      };
    },
    { deadline: Date.now() + 5000 },
  );
}
