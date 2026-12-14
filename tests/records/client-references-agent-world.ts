// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { withReferenceAgentProvider } from '../../packages/core-commands/src/index.ts';
import { DELEGATION_HEADER } from '../../packages/core-wire/src/index.ts';
import { agentPath, bearer, call, type Answer } from '../acceptance/world.ts';
import { harness } from '../authority/c32-clients-world.ts';
import { voiceDelegation } from './brand-voice-world.ts';
import { referenceClient, scannedComplete, send, start } from './client-references-world.ts';

export async function agentReference(): Promise<{
  readonly clientId: string;
  readonly referenceId: string;
  readonly credential: string;
}> {
  const clientId = await referenceClient();
  const upload = await start(clientId);
  send(upload.detail);
  expect((await scannedComplete(upload.referenceId)).status).toBe(200);
  const { world } = harness;
  await world.db.admin.execute(
    `insert into public.overseas_services
    (business_id,id,service,receives,stored_where,trains_on_it,contract,to_confirm,in_use,updated_by_actor)
    values ($1,$2,'replay','Synthetic references','Local test','no','Test assessment',false,true,$3)
    on conflict (business_id,lower(service)) do update set in_use = true, to_confirm = false`,
    [world.alpha, randomUUID(), world.ada.actorId],
  );
  await world.db.admin.execute(
    `update public.clients set model_egress = true,
    model_providers = array['replay'], handles_health = false where business_id = $1 and id = $2`,
    [world.alpha, clientId],
  );
  return {
    clientId,
    referenceId: upload.referenceId,
    credential: await voiceDelegation(clientId, `reference_${randomUUID().slice(0, 8)}`),
  };
}

export const agentList = (
  clientId: string,
  credential?: string,
  provider: string | null = 'replay',
  operationId: string = randomUUID(),
  extra: Readonly<Record<string, unknown>> = {},
): Promise<Answer> =>
  withReferenceAgentProvider(provider ?? undefined, () =>
    call(
      harness.world.api,
      agentPath('alpha', '/reference/list'),
      { operationId, clientId, ...extra },
      credential === undefined
        ? bearer(harness.world.agent.token)
        : { ...bearer(harness.world.agent.token), [DELEGATION_HEADER]: credential },
    ),
  );
