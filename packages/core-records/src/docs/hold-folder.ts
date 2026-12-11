// SPDX-License-Identifier: AGPL-3.0-only

import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';

/** Hold the destination from its root down, before a page, so erasure waits before reaching pages. */
export async function holdDocsFolder(tx: TenantQuery, folderId: string): Promise<boolean> {
  if (!isUuid(folderId)) return false;
  const rows = await tx.query<{ readonly id: string }>(
    `with recursive ancestors as (
       select id, parent_id, 0 as depth from public.docs_folders
        where business_id = $1 and id = $2::uuid
       union all
       select parent.id, parent.parent_id, child.depth + 1
         from public.docs_folders parent join ancestors child on parent.id = child.parent_id
        where parent.business_id = $1
     )
     select folder.id from public.docs_folders folder join ancestors a on a.id = folder.id
      where folder.business_id = $1 order by a.depth desc for key share of folder`,
    [tx.businessId, folderId.toLowerCase()],
  );
  return rows.some((row) => row.id === folderId.toLowerCase());
}
