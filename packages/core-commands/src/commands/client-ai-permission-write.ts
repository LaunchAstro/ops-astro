// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import {
  CLOUD_PROVIDERS,
  isClientPermissionOwner,
  isUuid,
  judgeClientAiRequest,
  readClientAiRequestFacts,
  readClientPrivacy,
  recordModelRequest,
  writeClientPrivacy,
  type RequestOutcome,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import { invalid } from './operands.ts';
import { applied, refused, refusedRetaining, type HandlerOutcome } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';

const FIXES: Readonly<Record<Exclude<RequestOutcome, 'applied'>, readonly string[]>> = {
  CLIENT_HANDLES_HEALTH: [
    'This request cannot turn AI use on because this client handles health information. Your request is recorded.',
  ],
  PROVIDER_NOT_ASSESSED: [
    'This request cannot turn AI use on until the team has assessed each AI service. Your request is recorded.',
  ],
  LOCAL_MODEL_REQUIRED: [
    'This request cannot turn AI use on for this service. Your request is recorded.',
  ],
};

const OWN_LOGIN = refuseCommand(
  'SCOPE_NOT_GRANTED',
  [],
  ['Only this client’s own login can make this choice.'],
);
const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  ['This client is archived. AI use can still be turned off.'],
);

export async function setClientAiPermission(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'client.set_ai_permission'>,
): Promise<HandlerOutcome> {
  if (!isUuid(request.clientId)) return refused(refuseNotFound(['clientId']));
  if (typeof request.enabled !== 'boolean')
    return refused(invalid('enabled', 'Choose true for AI use on, or false for off.'));
  const clientId = request.clientId.toLowerCase();
  const current = await readClientPrivacy(tx, clientId, true);
  if (current === undefined) return refused(refuseNotFound(['clientId']));
  if (!(await isClientPermissionOwner(tx, context.session, clientId))) {
    return refused(OWN_LOGIN);
  }
  const facts = await readClientAiRequestFacts(tx, clientId);
  if (facts === undefined) return refused(refuseNotFound(['clientId']));
  if (request.enabled && facts.archived) {
    return refused(ARCHIVED);
  }
  const providers = request.enabled ? CLOUD_PROVIDERS : [];
  const outcome = request.enabled
    ? await judgeClientAiRequest(tx, current.handlesHealth)
    : 'applied';
  const id = randomUUID();
  await recordModelRequest(
    tx,
    {
      id,
      enabled: request.enabled,
      clientId,
      providers,
      requestedBy: context.session.personId,
      requestedOn: facts.requestedOn,
      requestLink: `/portal/${clientId}/brand-voice/#ai-request-${id}`,
    },
    outcome,
    context.session.actorId,
  );
  if (outcome !== 'applied') return refusedRetaining(refuseCommand(outcome, [], FIXES[outcome]));
  await writeClientPrivacy(tx, clientId, { ...current, modelEgress: request.enabled, providers });
  return applied(clientId, null, { clientId, enabled: request.enabled });
}
