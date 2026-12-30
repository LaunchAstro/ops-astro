// SPDX-License-Identifier: AGPL-3.0-only
//
// What the operator is told of the file scanner itself (#4004): that it is silent, or that its
// signatures are old. Both are the installation's, not a business's, so the mark that one was told
// stands on the scanner's own row. The pass of any business may tell; the row's lock makes a second
// one wait and then find it told.

import type { TenantQuery } from '../../../core-records/src/index.ts';

interface Alarm {
  readonly signal: 'file-scanner-silent' | 'file-scanner-signatures-old';
  readonly mark: 'silence_told_at' | 'signatures_told_at';
  /** Never null: an unknown time is judged here, not left to a comparison. */
  readonly bad: string;
}

const ALARMS: readonly Alarm[] = [
  {
    signal: 'file-scanner-silent',
    mark: 'silence_told_at',
    // Never seen is how every installation begins, and is silence only once uploads are on.
    bad: `coalesce(s.seen_at < clock_timestamp() - interval '15 minutes', u.uploads_on)`,
  },
  {
    signal: 'file-scanner-signatures-old',
    mark: 'signatures_told_at',
    bad: `(s.seen_at is not null
            and coalesce(s.signatures_at < clock_timestamp() - interval '24 hours', true))`,
  },
];

/** Each alarm once as it begins and once in 24 hours while it lasts; a recovery empties its mark. */
export async function tellOfScanner(tx: TenantQuery): Promise<void> {
  for (const { signal, mark, bad } of ALARMS) {
    // oxlint-disable-next-line no-await-in-loop -- both write the one row
    const [moved] = await tx.query<{ readonly told: boolean }>(
      `update ops.file_scanner s
          set ${mark} = case when ${bad} then clock_timestamp() end
         from ops.file_uploads u
        where case when ${bad}
                then s.${mark} is null or s.${mark} < clock_timestamp() - interval '24 hours'
                else s.${mark} is not null end
        returning s.${mark} is not null as told`,
    );
    if (moved?.told === true) {
      // oxlint-disable-next-line no-await-in-loop -- in the transaction of its own mark
      await tx.query('insert into ops.api_events (kind) values ($1)', [signal]);
    }
  }
}
