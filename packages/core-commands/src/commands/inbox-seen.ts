// SPDX-License-Identifier: AGPL-3.0-only
//
// `inbox.seen` (INB-1d): the recipient opens their own item. The stamp is their
// attention row, a preference keyed by the item and never a field on it. An owed
// item stays open and counted; a mention is news, so its recipient opening it
// closes it (#4055), and an agent key acting for them does not. The key is
// self-scoped (`preference:write`): no grant is asked, and the only rows it can
// write are the caller's own.

import { shareAccessLock, stampSeen, type TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { refuseNotFound } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';

/**
 * Another person's item, another business's and an unknown one get one answer.
 * The access lock comes first, shared, as every mark takes it (`read-marks.ts`):
 * access that ended before it is seen, and one ending now waits for this stamp.
 */
export async function stampOwnSeen(
  tx: TenantQuery,
  context: CommandContext,
  itemId: string,
): Promise<HandlerOutcome> {
  await shareAccessLock(tx);
  return (await stampSeen(
    tx,
    context.session.personId,
    itemId,
    context.session.credentialScope === undefined,
  ))
    ? applied(null, null, { itemId })
    : refused(refuseNotFound());
}
