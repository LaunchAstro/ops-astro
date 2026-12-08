// SPDX-License-Identifier: AGPL-3.0-only
//
// `record.set_external_id` (#2643, CS-12.30, RC-16): a client's Xero
// ContactID pasted, replaced or cleared, the tracked action `billing mapping
// changed (client, contact)`. `billing:manage` is asked of that client (party
// scope) by the envelope, with the money step-up beside it, and again at
// commit; never an agent's (an agent holds no money key and no `manage`).
// The store locks the client, refuses an archived one, keeps one ContactID to
// one client of the business and keeps the old and new id
// (`core-records/src/records/external-ids.ts`). Nothing here calls Xero: the
// id is saved unverified until the Xero connection can read its name (#589).
//
// The applied detail names the record, the system and whether it changed,
// never an id; the id is read back by `record.get`.

import { isUuid, setExternalId, xeroContactIdOf } from '../../../core-records/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid } from './operands.ts';
import { refuseNotFound } from './refusal.ts';
import type { RequestOf } from './handler-types.ts';

const RECORD_FIX = 'Send recordId as a client’s id from client.list.';
const SYSTEM_FIX = 'Send sourceSystem "xero"; it is the one outside system a client maps to.';
const ID_FIX =
  'Paste the Xero ContactID as it shows in Xero: 32 hexadecimal digits in five groups (8-4-4-4-12), or null to clear it.';

export async function setRecordExternalId(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'record.set_external_id'>,
): Promise<HandlerOutcome> {
  const { recordId, sourceSystem, sourceId } = request;
  // Absent is a missing field; present and not a client record's id answers as
  // a made-up record does, as `record.update` answers.
  if (typeof recordId !== 'string') return refused(invalid('recordId', RECORD_FIX));
  if (!isUuid(recordId)) return refused(refuseNotFound(['recordId']));
  if (sourceSystem !== 'xero') return refused(invalid('sourceSystem', SYSTEM_FIX));
  const id = sourceId === null ? null : xeroContactIdOf(sourceId);
  if (id === undefined) return refused(invalid('sourceId', ID_FIX));
  const target = recordId.toLowerCase();
  const done = await setExternalId(tx, {
    recordId: target,
    system: 'xero',
    sourceId: id,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!done.ok) return refused(done.refusal);
  return applied(target, null, {
    recordId: target,
    sourceSystem: 'xero',
    changed: done.changed,
    verified: false,
  });
}
