// SPDX-License-Identifier: AGPL-3.0-only
import { payloadDigest } from '../../core-digest/src/index.ts';
import {
  checkDelegatedAuthority,
  clientFoldersIn,
  delegatingSubjects,
  readDocsTree,
  readPageOutsideClientFolders,
  readStands,
  resolveLiveById,
  treeWithout,
  writeStands,
  type Delegation,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import type { ToolCall } from '../../core-wire/src/index.ts';

interface Work {
  readonly holder: string;
  readonly delegation: string;
  readonly attempt: string;
}

/** Derive identity from the lease at every bind, including admission and carriage. */
async function workOf(tx: TenantQuery, leaseId: string, taskId: string): Promise<Work | undefined> {
  const [work] = await tx.query<Work>(
    `select l.holder_actor_id as holder, l.delegation_id as delegation, a.id as attempt
       from public.leases l
       join public.attempts a on a.business_id = l.business_id and a.lease_id = l.id
       join public.planned_runs r on r.business_id = l.business_id and r.id = l.run_id
       join public.records t on t.business_id = r.business_id and t.id = r.task_id
      where l.business_id = $1 and l.id = $2 and r.task_id = $3
        and l.state = 'live' and l.expires_at > clock_timestamp()
        and t.uuid_7 is null and t.deleted_at is null
      for share of l`,
    [tx.businessId, leaseId, taskId],
  );
  return work;
}

/** Reuse the door's delegation predicate and business-wide Docs grant checks. */
async function authority(
  tx: TenantQuery,
  work: Work,
  taskId: string,
  action: 'read' | 'write',
): Promise<boolean> {
  await tx.query('select 1 from public.delegations where business_id = $1 and id = $2 for share', [
    tx.businessId,
    work.delegation,
  ]);
  const delegation = await resolveLiveById(tx, work.holder, work.delegation);
  if (delegation === undefined) return false;
  const asked = {
    collection: 'docs',
    action,
    scope: { kind: 'record' as const, id: taskId },
    grantScope: { kind: 'business' as const, id: null },
  };
  if (!(await checkDelegatedAuthority(tx, delegation, asked)).ok) return false;
  const subjects = await delegatingSubjects(tx, delegation);
  const stands = action === 'read' ? readStands : writeStands;
  if (!(await stands(tx, subjects))) return false;
  // Grant locks can wait past a delegation's expiry. Read the clock and authority again.
  const live: Delegation | undefined = await resolveLiveById(tx, work.holder, work.delegation);
  return live !== undefined && (await checkDelegatedAuthority(tx, live, asked)).ok;
}

interface Receipt {
  readonly folderId: string | null;
  readonly pageId: string | null;
  readonly version: number | null;
}

async function receiptOf(
  tx: TenantQuery,
  work: Work,
  taskId: string,
  operationId: string,
  call: ToolCall,
): Promise<Receipt | undefined> {
  const [receipt] = await tx.query<Receipt>(
    `select result -> 'detail' ->> 'folderId' as "folderId",
            result -> 'detail' ->> 'pageId' as "pageId",
            (result -> 'detail' ->> 'version')::int as version
       from public.operations
      where business_id = $1 and actor_id = $2 and operation_id = $3
        and command = $4 and outcome = 'applied' and payload_digest = $5
        and result ->> 'auditSubjectId' = $6`,
    [
      tx.businessId,
      work.holder,
      operationId,
      call.name,
      payloadDigest({ command: call.name, ...call.args, taskId }),
      taskId,
    ],
  );
  return receipt;
}

/**
 * A Docs result's bytes, always from the broker's rows and under current authority, within the
 * same bounds as the agent's own Docs reads (`docs-agent.ts`).
 */
export async function docsResult(
  tx: TenantQuery,
  leaseId: string,
  taskId: string,
  operationId: string,
  call: ToolCall,
): Promise<string | undefined> {
  const work = await workOf(tx, leaseId, taskId);
  if (
    work === undefined ||
    !new RegExp(`^docs:${work.attempt}:[1-9][0-9]*$`, 'u').test(operationId)
  )
    return undefined;
  const action = call.name === 'docs.tree' || call.name === 'docs.page' ? 'read' : 'write';
  if (!(await authority(tx, work, taskId, action))) return undefined;
  const receipt = await receiptOf(tx, work, taskId, operationId, call);
  if (receipt === undefined) return undefined;
  switch (call.name) {
    case 'docs.tree': {
      const tree = await readDocsTree(tx);
      return JSON.stringify(treeWithout(tree, clientFoldersIn(tree)));
    }
    case 'docs.page': {
      const page = await readPageOutsideClientFolders(tx, String(call.args['pageId']));
      return page === undefined ? undefined : JSON.stringify({ document: page });
    }
    case 'docs.create_folder':
      return receipt.folderId === null ? undefined : JSON.stringify({ folderId: receipt.folderId });
    case 'docs.create_page':
    case 'docs.update_page':
      return receipt.pageId === null || receipt.version === null
        ? undefined
        : JSON.stringify({ pageId: receipt.pageId, version: receipt.version });
    default:
      return undefined;
  }
}
