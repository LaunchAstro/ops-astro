// SPDX-License-Identifier: AGPL-3.0-only

import type { TenantQuery } from '../tenancy/database.ts';

export interface ClientAnchor {
  readonly typeId: string;
  readonly name: string;
  readonly archived: boolean;
  readonly noAgentEdits: boolean;
  readonly revision: number;
  readonly data: Readonly<Record<string, unknown>>;
}

/** The client and its record, both locked when `lock`: the client row first, then the record. */
export async function clientAnchorOf(
  tx: TenantQuery,
  recordId: string,
  lock: boolean,
): Promise<ClientAnchor | undefined> {
  const clients = await tx.query<{
    readonly name: string;
    readonly archived: boolean;
    readonly no_agent_edits: boolean;
  }>(
    `select name, archived_at is not null as archived, no_agent_edits from public.clients
      where business_id = $1 and id = $2::uuid ${lock ? 'for update' : ''}`,
    [tx.businessId, recordId],
  );
  const client = clients[0];
  if (client === undefined) return undefined;
  const records = await tx.query<{
    readonly type_id: string;
    readonly revision: string;
    readonly data: Record<string, unknown>;
  }>(
    `select r.record_type_id as type_id, r.revision::text as revision, r.data
       from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
      where r.business_id = $1 and r.id = $2::uuid and t.key = 'client' and r.deleted_at is null
      ${lock ? 'for update of r' : ''}`,
    [tx.businessId, recordId],
  );
  const record = records[0];
  if (record === undefined) return undefined;
  return {
    typeId: record.type_id,
    name: client.name,
    archived: client.archived,
    noAgentEdits: client.no_agent_edits,
    revision: Number(record.revision),
    data: record.data,
  };
}
