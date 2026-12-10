// SPDX-License-Identifier: AGPL-3.0-only
import type { Handler } from './handler-types.ts';
import { applied, refused } from './outcome.ts';
import { REFUSALS, STORE_OFF } from './media-refusals.ts';
import { refuseCommand } from './refusal.ts';
import { deploymentMediaReadBack } from './media-readback-context.ts';

const HINTS = new Set(['wnam', 'enam', 'weur', 'eeur', 'apac', 'oc']);

export const storeReadBack: Handler<'media.store_read_back'> = async (tx, context, request) => {
  if (typeof request.hint !== 'string' || !HINTS.has(request.hint))
    return refused(
      refuseCommand(
        'FIELD_VALUE_INVALID',
        ['hint'],
        ['Name an R2 location hint: wnam, enam, weur, eeur, apac or oc.'],
      ),
    );
  const readBack = deploymentMediaReadBack();
  if (readBack === undefined) return refused(STORE_OFF);
  const ended = await context.standsNow?.();
  if (ended !== undefined) return refused(ended);
  const observation = await readBack();
  if ('refused' in observation) return refused(REFUSALS.STORE_REFUSED);
  const { bucket, location, abortDays } = observation;
  if (!Number.isInteger(abortDays) || abortDays < 1 || abortDays > 7)
    return refused(REFUSALS.STORE_REFUSED);
  await tx.query(
    `insert into public.media_store_install
       (business_id, bucket, hint, reported_location, abort_incomplete_days, read_at)
     values ($1, $2, $3, $4, $5, clock_timestamp())
     on conflict (business_id) do update set bucket = excluded.bucket, hint = excluded.hint,
       reported_location = excluded.reported_location,
       abort_incomplete_days = excluded.abort_incomplete_days, read_at = excluded.read_at`,
    [tx.businessId, bucket, request.hint, location, abortDays],
  );
  return applied(null, null, { bucket, hint: request.hint, location, abortDays });
};
