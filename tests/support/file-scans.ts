// SPDX-License-Identifier: AGPL-3.0-only
//
// How a test gets a reference into a state only the file scanner can give it
// (20261226030000). The database refuses `ready` and `refused` to everyone but
// the scan's own functions, the owner included, so nothing here writes a state:
// a waiting reference is claimed and landed through those functions, as the
// scanner would, and uploads are switched on as the operator would.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

type Admin = Pick<AdminConnection, 'execute'>;

/** The store's tag every landed test file carries unless a case names another. */
export const SEEN_TAG = 'made-up-tag';
export const SCAN_ENGINE = 'test-only-scanner';

export type Refusal = 'virus' | 'unreadable' | 'mismatch';

export interface Claimed {
  readonly scan: string;
  readonly claim: string;
  readonly object_key: string;
  readonly bytes: string;
  readonly digest: string;
}

/** The scanner is seen, its signatures are fresh and its self-test passed, all just now. */
export async function beatScanner(admin: Admin): Promise<void> {
  await admin.execute('select ops.file_scanner_beat($1, clock_timestamp(), true)', [SCAN_ENGINE]);
}

/** Uploads on, by the switch and its own conditions. */
export async function openUploads(admin: Admin): Promise<void> {
  await beatScanner(admin);
  await admin.execute('select ops.set_file_uploads(true, $1, $2)', [
    'test operator',
    'made-up answer about the bucket',
  ]);
}

/** Claims this reference's scan, before any other that is due. */
export async function claimScan(
  admin: Admin,
  business: string,
  referenceId: string,
): Promise<Claimed> {
  await admin.execute(
    `update public.file_scans set next_at = '-infinity'
      where business_id = $1 and reference_id = $2 and state = 'waiting'`,
    [business, referenceId],
  );
  const [claimed] = await admin.execute<Claimed>('select * from ops.claim_file_scan($1)', [
    business,
  ]);
  if (claimed === undefined) throw new Error('file scan fixture: nothing was due');
  return claimed;
}

/** Lands a waiting reference: `clean`, or refused for one of the scanner's own reasons. */
export async function landScan(
  admin: Admin,
  business: string,
  referenceId: string,
  verdict: 'clean' | Refusal = 'clean',
  tag: string = SEEN_TAG,
): Promise<void> {
  const claimed = await claimScan(admin, business, referenceId);
  const [answer] = await admin.execute<{ landed: boolean }>(
    `select ops.land_file_scan($1, $2, $3, $4, $5, $6, $7, $8, $9, clock_timestamp()) as landed`,
    [
      business,
      claimed.scan,
      claimed.claim,
      verdict === 'clean' ? 'clean' : 'refused',
      verdict === 'clean' ? null : verdict,
      claimed.bytes,
      claimed.digest,
      tag,
      SCAN_ENGINE,
    ],
  );
  if (answer?.landed !== true) throw new Error(`file scan fixture: ${verdict} did not land`);
}

/** The store has no such object, five times over: the reference is refused as missing. */
export async function missScan(admin: Admin, business: string, referenceId: string): Promise<void> {
  for (let time = 0; time < 5; time += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    const claimed = await claimScan(admin, business, referenceId);
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    await admin.execute(`select ops.defer_file_scan($1, $2, $3, 'absent')`, [
      business,
      claimed.scan,
      claimed.claim,
    ]);
  }
}
