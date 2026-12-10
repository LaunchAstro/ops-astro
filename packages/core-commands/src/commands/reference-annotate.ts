// SPDX-License-Identifier: AGPL-3.0-only
import {
  isUuid,
  type TenantQuery,
  annotateReference,
  referenceNote,
  referenceInvalid,
  referenceMissing,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { referenceJudge } from './reference-authority.ts';

export async function annotateClientReference(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'reference.annotate'>,
): Promise<HandlerOutcome> {
  if (!isUuid(request.referenceId)) return refused(referenceMissing());
  const note = referenceNote(request.field, request.value);
  if (note === undefined) return refused(referenceInvalid(['field', 'value']));
  const referenceId = String(request.referenceId).toLowerCase();
  const result = await annotateReference(
    tx,
    referenceId,
    context.session.personId,
    note,
    referenceJudge(tx, context),
  );
  return 'refused' in result
    ? refused(result)
    : applied(null, null, { referenceId, field: note.field, ...result });
}
