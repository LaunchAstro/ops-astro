// SPDX-License-Identifier: AGPL-3.0-only
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

/** Counts include intent still waiting in the domain tables while preparation is off. */
export async function cloudMailStatus(admin: AdminConnection): Promise<unknown> {
  return await admin.transaction(
    async (query) => {
      await query('set transaction read only');
      return {
        control: await query(
          'select mode, owner_test_job is not null as test_reserved, lease_until > clock_timestamp() as in_flight, day_reserved, daily_limit from ops.mail_control',
        ),
        queues: await query(`select recipient_class, kind, state, count(*)::int as messages,
        floor(extract(epoch from clock_timestamp() - min(created_at)) / 60)::int as oldest_minutes,
        count(*) filter (where needs_attention)::int as needs_attention
        from ops.mail_jobs group by recipient_class, kind, state order by recipient_class, kind, state`),
        invitationIntents:
          await query(`select case when i.client_id is null then 'staff' else 'client' end as recipient_class,
        count(*)::int as invitations, floor(extract(epoch from clock_timestamp() - min(i.created_at)) / 60)::int as oldest_minutes
        from public.invitations i where i.state = 'pending' and i.expires_at > clock_timestamp()
          and (select count(*) from public.audit_events a where a.business_id = i.business_id
            and a.subject_record_id = i.id and a.outcome = 'applied'
            and a.command in ('invitation.create', 'invitation.resend', 'client_login.invite', 'client_login.resend'))
          > (select count(*) from public.enrolment_tokens t where t.business_id = i.business_id and t.invitation_id = i.id)
        group by 1 order by 1`),
        unpreparedPasswordLinks:
          await query(`select case when i.client_id is null then 'staff' else 'client' end as recipient_class,
        count(*)::int as links from public.first_password_links f
        join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
        join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
        where f.completed_at is null and not exists (select 1 from public.password_reset_tokens t
          where t.business_id = f.business_id and t.link_id = f.id and t.link_generation = f.generation)
        group by 1 order by 1`),
      };
    },
    { deadline: Date.now() + 5000 },
  );
}
