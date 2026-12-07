// SPDX-License-Identifier: AGPL-3.0-only
//
// `record.update` (#2642, RC-14): a client's facts changed as one version, the
// tracked action `record.fields changed (type, fields, version)`. The grant is
// asked at the client's party scope by the envelope (`prepare.ts`); the store
// locks the client and its record, compares the revision, checks each value
// against its field and writes each changed field's old and new value
// (`core-records/src/clients/client-record.ts`). The applied detail names the
// changed fields, never a value; the values are read back by `record.get`.

import { isUuid, updateClientRecord } from '../../../core-records/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid, isFieldMap } from './operands.ts';
import { refuseNotFound } from './refusal.ts';
import type { RequestOf } from './handler-types.ts';
import type { CommandContext } from './context.ts';
import { changeContact, personCaller } from './contact-handlers.ts';

/** The request's fields map, which the surface row has already shaped as an object. */
const RECORD_FIX = 'Send recordId as a client’s id from client.list.';
const FIELDS_FIX = 'Send fields as an object of field keys and values; null or "" clears one.';

/**
 * The write from the person envelope: a person's, or a standing agent
 * credential's (API-2, served through the same envelope), which is an agent's
 * and so meets the client's "no agent edits" switch like a delegation does.
 */
export async function updateRecord(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'record.update'>,
): Promise<HandlerOutcome> {
  // #2644: a contact's card, through the client the request names.
  if (request.clientRecordId !== undefined) {
    return await changeContact(tx, personCaller(context), request);
  }
  const byAgent = context.session.credentialScope !== undefined;
  return await updateRecordAs(tx, context.session.actorId, request, byAgent);
}

/** What either path asks: the fields map is checked here, whichever path it came by. */
export interface RecordUpdateAsked {
  readonly operationId: string;
  readonly recordId: unknown;
  readonly expectedRevision?: unknown;
  readonly fields: unknown;
}

/** The write, as a person or (`byAgent`) as an agent under its delegation; `actorId` is the caller's. */
export async function updateRecordAs(
  tx: TenantQuery,
  actorId: string,
  request: RecordUpdateAsked,
  byAgent: boolean,
): Promise<HandlerOutcome> {
  const { recordId, fields } = request;
  // Absent is a missing field; present and not a client record's id answers
  // as a made-up record does (as `onboarding.step_result` answers).
  if (typeof recordId !== 'string') return refused(invalid('recordId', RECORD_FIX));
  if (!isUuid(recordId)) return refused(refuseNotFound(['recordId']));
  if (!isFieldMap(fields) || Object.keys(fields).length === 0) {
    return refused(invalid('fields', FIELDS_FIX));
  }
  const done = await updateClientRecord(tx, {
    recordId: recordId.toLowerCase(),
    expectedRevision: request.expectedRevision,
    fields,
    actorId,
    operationId: request.operationId,
    byAgent,
  });
  if (!done.ok) return refused(done.refusal);
  const keys = done.changed.map((change) => change.key).toSorted();
  // The chained audit event names the changed fields, never a value (S2650-2).
  return {
    ...applied(recordId.toLowerCase(), done.revision, {
      recordId: recordId.toLowerCase(),
      type: 'client',
      version: done.revision,
      fields: keys,
    }),
    fieldChanges: { version: 1, keys },
  };
}
