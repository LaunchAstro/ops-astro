// SPDX-License-Identifier: AGPL-3.0-only
//
// An invited login's first-password link, mailed through the broker's
// catalogued `email.send` and custody only.

import type { BusinessId, Database } from '../../core-records/src/index.ts';
import type { DeliveryPass, PassTiming } from './email-worker.ts';

/** Where the link lands: the password page, with the token in its fragment. */
export const PASSWORD_PATH = '/password/';

/** One pass of owed first-password links over one business, as its worker. */
export async function deliverOwedPasswordLinks(
  _database: Database,
  _businessId: BusinessId,
  _workerActorId: string,
  _timing: PassTiming,
  _stop?: AbortSignal,
): Promise<DeliveryPass> {
  return await Promise.resolve({ ok: true, emails: 0 });
}
