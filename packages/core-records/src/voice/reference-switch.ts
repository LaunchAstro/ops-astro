// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether reference uploads are open (#4004, `ops.file_uploads` and `ops.file_scanner`). The
// database's owner turns them on, and they pause by themselves once the file scanner has not been
// seen for a day: files would only pile up unchecked. What is uploaded already is finished,
// checked, downloaded and removed whatever this says.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';

export type UploadsState = 'open' | 'paused' | 'off';

export async function uploadsState(tx: TenantQuery): Promise<UploadsState> {
  const [row] = await tx.query<{ readonly state: UploadsState }>(
    `select case when not switch.uploads_on then 'off'
                 when scanner.seen_at > clock_timestamp() - interval '24 hours' then 'open'
                 else 'paused' end as state
       from ops.file_uploads as switch cross join ops.file_scanner as scanner`,
  );
  return row?.state ?? 'off';
}

/**
 * The refusal of a new upload, or of new links for one that was begun: off holds both, a pause
 * holds a new upload alone. Asked by whatever signs, so no way to a link goes round it.
 */
export async function uploadsClosed(
  tx: TenantQuery,
  wanted: 'a start' | 'links',
): Promise<CommandRefusal | undefined> {
  const state = await uploadsState(tx);
  if (state === 'off')
    return refuseCommand('MEDIA_STORE_OFF', [], ['Reference uploads are switched off.']);
  return state === 'paused' && wanted === 'a start'
    ? refuseCommand('UPLOADS_PAUSED', [], ['Uploads are paused. Your files so far are safe.'])
    : undefined;
}
