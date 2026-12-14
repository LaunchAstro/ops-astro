// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';

/** Used with message c and reader membership m, including historical windows. */
export const THREAD_ROOT_READABLE = `(c.uuid_3 is null or exists (
  select 1 from public.records root where root.business_id = c.business_id
    and root.id = c.uuid_3 and root.record_type_id = c.record_type_id
    and root.uuid_4 = c.uuid_4 and root.uuid_3 is null and root.deleted_at is null
    and root.ts_1 >= m.joined_at and (m.left_at is null or root.ts_1 <= m.left_at)))`;

/** The caller holds the conversation lock and has refreshed staff and grant authority. */
export async function readableThreadRoot(
  tx: TenantQuery,
  conversationId: string,
  personId: string,
  parentId: unknown,
): Promise<boolean> {
  if (typeof parentId !== 'string' || !isUuid(parentId)) return false;
  const rows = await tx.query(
    `select 1 from public.records root
       join public.record_types t on t.business_id = root.business_id
        and t.id = root.record_type_id and t.key = 'task_comment'
       join public.team_conversation_members m on m.business_id = root.business_id
        and m.conversation_id = root.uuid_4 and m.person_id = $3 and m.left_at is null
      where root.business_id = $1 and root.id = $4 and root.uuid_4 = $2
        and root.uuid_3 is null and root.deleted_at is null and root.ts_1 >= m.joined_at`,
    [tx.businessId, conversationId, personId, parentId],
  );
  return rows.length > 0;
}
