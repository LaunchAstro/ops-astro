// SPDX-License-Identifier: AGPL-3.0-only
import { INTERNAL_ROLE_KEYS } from './internal-roles.ts';

/** A party task:read grant reaches live tasks of that client for active staff only. */
export function clientTaskRead(grant: string, task: string): string {
  return `(${grant}.scope_kind = 'party'
    and ${grant}.collection = 'task' and ${grant}.action = 'read'
    and ${task}.business_id = ${grant}.business_id and ${task}.uuid_7 = ${grant}.scope_id
    and ${task}.deleted_at is null
    and exists (select 1 from public.record_types client_task_type
                 where client_task_type.business_id = ${task}.business_id and client_task_type.id = ${task}.record_type_id
                   and client_task_type.key = 'task')
    and exists (select 1 from public.memberships cm
                 where cm.business_id = ${grant}.business_id and cm.active
                   and cm.role_key in (${INTERNAL_ROLE_KEYS.map((key) => `'${key}'`).join(', ')})
                   and ((${grant}.subject_kind = 'person' and cm.person_id = ${grant}.subject_id)
                        or (${grant}.subject_kind = 'actor' and exists (
                              select 1 from public.actors ca
                               where ca.business_id = ${grant}.business_id
                                 and ca.id = ${grant}.subject_id and ca.kind = 'person'
                                 and ca.active and ca.person_id = cm.person_id)))))`;
}

/** Project a grant to business/record scopes for admission snapshots, in their own statement. */
export function taskGrantScopes(grant: string): string {
  return `lateral (
    select ${grant}.scope_kind, ${grant}.scope_id
     where ${grant}.scope_kind in ('business', 'record')
    union all
    select 'record', cr.id from public.records cr where ${clientTaskRead(grant, 'cr')}
  )`;
}
