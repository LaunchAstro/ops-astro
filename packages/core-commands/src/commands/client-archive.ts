// SPDX-License-Identifier: AGPL-3.0-only
//
// `client.archive` and `client.unarchive` (#2209): the tracked actions
// `client archived` and `client unarchived` under `record:manage` on the
// business, never an agent's. The store decides under the client's row lock
// (`core-records/src/clients/clients.ts`); a client of another business, or
// none, is NOT_FOUND, and the applied detail carries the client's id alone.

import { archiveClient, isUuid, unarchiveClient } from '../../../core-records/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { refuseNotFound } from './refusal.ts';
import type { CommandRequest } from './requests.ts';

type Request = CommandRequest & { readonly command: 'client.archive' | 'client.unarchive' };

export async function setClientArchived(
  tx: TenantQuery,
  context: CommandContext,
  request: Request,
): Promise<HandlerOutcome> {
  const { clientId } = request;
  if (typeof clientId !== 'string' || !isUuid(clientId)) {
    return refused(refuseNotFound(['clientId']));
  }
  const id = clientId.toLowerCase();
  const done =
    request.command === 'client.archive'
      ? await archiveClient(tx, id, context.session.actorId)
      : await unarchiveClient(tx, id);
  if (!done.ok) return refused(done.refusal);
  return applied(id, null, { clientId: id });
}
