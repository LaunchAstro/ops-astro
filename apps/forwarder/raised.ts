// SPDX-License-Identifier: AGPL-3.0-only
//
// The alerts one pass of the forwarder raised: kept for the sink (0048), logged
// for the operations view (0069), and how the log says which quiet times still
// run. The page's own alert (#1452) is quiet for everybody at once; a read's
// (#3999) for one caller and one kind of read, by the digest `quietKeyOf` makes.

import type { AdminConnection } from '../../packages/core-records/src/index.ts';
import type { AlertKind } from '../api/alerts/catalogue.ts';
import { RULES } from '../api/alerts/detect.ts';

export type Execute = AdminConnection['execute'];

/** An alert kept until the sink takes it, its id at the sink fixed when it was raised. */
export interface Kept {
  readonly kind: AlertKind;
  readonly id: string;
}
export interface Raised extends Kept {
  /** Of a read's alert, whose quiet time it starts; null for any other. */
  readonly scope: string | null;
}

/**
 * When the page's reports last raised their alert, if within its quiet time. The
 * log is asked only while such a row waits, so a forwarder ahead of the migration
 * that lets it read the kind (20261223070000) still makes its passes.
 */
async function pageQuiet(execute: Execute): Promise<readonly (readonly [string, number])[]> {
  const kind = 'password-refused';
  const { alert, quietMs = 0 } = RULES[kind];
  const [waiting] = await execute('select 1 from ops.api_events where kind = $1 limit 1', [kind]);
  if (waiting === undefined) return [];
  const [row] = await execute<{ at: Date | null }>(
    `select max(at) as at from ops.security_alert_log
      where kind = $1 and at > now() - make_interval(secs => $2)`,
    [alert, quietMs / 1000],
  );
  const at = row?.at ?? null;
  return at === null ? [] : [[kind, at.getTime()]];
}

/** When each caller's quiet time for a kind of read began, of those that may still run. */
async function readersQuiet(execute: Execute): Promise<readonly (readonly [string, number])[]> {
  const rows = await execute<{ scope: string; at: Date }>(
    `select scope, max(at) as at from ops.security_alert_log
      where scope is not null and at > now() - make_interval(secs => $1) group by scope`,
    [(RULES.export.quietMs ?? 0) / 1000],
  );
  return rows.map(({ scope, at }) => [scope, at.getTime()]);
}

/** When each quiet time that may still run began, by `quietKeyOf`. */
export const quietSince = async (execute: Execute): Promise<ReadonlyMap<string, number>> =>
  new Map([...(await pageQuiet(execute)), ...(await readersQuiet(execute))]);

/**
 * Each alert is kept with its id, fixed now, as the signals it counted go: a
 * send that fails leaves it to the next pass under the same id (0048). One
 * newly kept is logged by kind and time for the operations view (0069), a
 * read's with its scope, in this statement, and stays there after the sink
 * takes it.
 */
export async function keepRaised(execute: Execute, raised: readonly Raised[]): Promise<void> {
  await execute(
    `with raised as (select * from unnest($1::text[], $2::text[], $3::text[])
         with ordinality as a(id, kind, scope, n)),
       kept as (insert into ops.api_alerts (id, kind)
         select id, kind from raised order by n on conflict (id) do nothing returning id)
       insert into ops.security_alert_log (kind, scope)
         select kind, scope from raised join kept using (id) order by n`,
    [
      raised.map((alert) => alert.id),
      raised.map((alert) => alert.kind),
      raised.map((alert) => alert.scope),
    ],
  );
}
