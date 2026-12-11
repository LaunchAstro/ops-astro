// SPDX-License-Identifier: AGPL-3.0-only

import { advisoryLock, type TenantQuery } from '../tenancy/database.ts';
import { holdClientModelUse } from '../clients/privacy.ts';

export type AgentModelProvider = 'claude' | 'chatgpt';

/** The caller holds access-shared before identity/delegation rows and this key. */
export async function holdAgentModelProvider(
  tx: TenantQuery,
  agentActorId: string,
): Promise<AgentModelProvider | undefined> {
  await advisoryLock(
    tx,
    `agent-model-binding:${tx.businessId}:${agentActorId.toLowerCase()}`,
    'shared',
  );
  const [binding] = await tx.query<{ readonly provider: AgentModelProvider | null }>(
    `select b.provider from public.agent_model_bindings b
       join public.actors a on a.business_id = b.business_id and a.id = b.agent_actor_id
      where b.business_id = $1 and b.agent_actor_id = $2::uuid and a.kind = 'agent' and a.active`,
    [tx.businessId, agentActorId],
  );
  return binding?.provider ?? undefined;
}

/** Content admission deliberately reveals none of the binding or client policy's reasons. */
export async function holdAgentClientModelUse(
  tx: TenantQuery,
  agentActorId: string,
  clientId: string,
): Promise<boolean> {
  const provider = await holdAgentModelProvider(tx, agentActorId);
  return provider !== undefined && (await holdClientModelUse(tx, clientId, provider)).ok;
}
