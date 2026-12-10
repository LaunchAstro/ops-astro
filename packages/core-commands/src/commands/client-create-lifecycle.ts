// SPDX-License-Identifier: AGPL-3.0-only
import { updateClientRecord, type TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { refuseCommand } from './refusal.ts';

/** Finish inside client.create's envelope: a field refusal rolls its new client back too. */
export async function finishClientCreation(
  tx: TenantQuery,
  context: CommandContext,
  request: { readonly operationId: string; readonly lifecycle?: unknown },
  clientId: string,
): Promise<HandlerOutcome> {
  if (request.lifecycle === undefined) return applied(clientId, null, { clientId });
  if (request.lifecycle !== 'Lead') {
    return refused(
      refuseCommand(
        'FIELD_VALUE_INVALID',
        ['lifecycle'],
        ['Use Lead for a new lead, or omit lifecycle to create a client.'],
      ),
    );
  }
  const changed = await updateClientRecord(tx, {
    recordId: clientId,
    expectedRevision: 1,
    fields: { lifecycle: 'Lead' },
    actorId: context.session.actorId,
    operationId: request.operationId,
    byAgent: context.session.credentialScope !== undefined,
  });
  if (!changed.ok) return refused(changed.refusal);
  return applied(clientId, changed.revision, { clientId });
}
