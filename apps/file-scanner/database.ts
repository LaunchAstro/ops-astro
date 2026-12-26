// SPDX-License-Identifier: AGPL-3.0-only
//
// The scanner's four database functions (20261226030000, #4004), and no other
// statement but the look at its own login. The login is a member of
// `ops_astro_scanner` alone and reads no table: which file is due, whether a
// claim still stands and whether a verdict may land are the database's to say.

import { connect, type BusinessId, type Database } from '../../packages/core-records/src/index.ts';
import type { EngineVersion } from './engine.ts';
import type { ClaimedScan, Outcome } from './scan.ts';

export interface ScanDatabase {
  /** The business's oldest due scan under a fresh claim, or undefined when none is due. */
  claim(business: string): Promise<ClaimedScan | undefined>;
  /** Lands or defers under the claim; false when the claim no longer stood and nothing changed. */
  settle(
    business: string,
    claimed: ClaimedScan,
    outcome: Outcome,
    version: EngineVersion,
  ): Promise<boolean>;
  /** The heartbeat; `selfTest` is null when none was made since the last one. */
  beat(version: EngineVersion, selfTest: boolean | null): Promise<void>;
}

export const SCANNER_ROLE = 'ops_astro_scanner';

interface ClaimedRow {
  readonly scan: string;
  readonly claim: string;
  readonly object_key: string;
  /** A bigint, which the driver gives as text. */
  readonly bytes: string;
  readonly digest: string;
}

const LAND = `select ops.land_file_scan($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text,
  $6::bigint, $7::text, $8::text, $9::text, $10::timestamptz) as done`;
const DEFER = 'select ops.defer_file_scan($1::uuid, $2::uuid, $3::uuid, $4::text) as done';
const BEAT = 'select ops.file_scanner_beat($1::text, $2::timestamptz, $3::boolean) as done';
const LOGIN = `
  select r.rolsuper or r.rolbypassrls or r.rolcreaterole or r.rolcreatedb or r.rolreplication
           as powers,
         coalesce((select string_agg(distinct g.rolname, ',' order by g.rolname)
                     from pg_catalog.pg_auth_members m
                     join pg_catalog.pg_roles g on g.oid = m.roleid
                    where m.member = r.oid), '') as groups
    from pg_catalog.pg_roles r
   where r.rolname = session_user`;

// oxlint-disable-next-line max-lines-per-function -- one adapter declares the four functions and the look at the login
export function scanDatabase(
  database: Pick<Database, 'withBusiness'>,
  businesses: readonly string[],
): ScanDatabase & { loginProblem(): Promise<string | undefined> } {
  const ask = async <Row>(
    business: string,
    text: string,
    values: readonly unknown[],
  ): Promise<Row | undefined> =>
    await database.withBusiness(business as BusinessId, async (tx) => {
      const [row] = await tx.query<Row>(text, values);
      return row;
    });
  const done = async (business: string, text: string, values: readonly unknown[]) =>
    (await ask<{ done: boolean }>(business, text, values))?.done === true;
  // The heartbeat and the login are no business's; the wrapper asks for one all the same.
  const any = businesses[0] ?? '';

  return {
    claim: async (business) => {
      const row = await ask<ClaimedRow>(
        business,
        'select scan, claim, object_key, bytes, digest from ops.claim_file_scan($1::uuid)',
        [business],
      );
      return (
        row && {
          scan: row.scan,
          claim: row.claim,
          key: row.object_key,
          bytes: Number(row.bytes),
          digest: row.digest,
        }
      );
    },
    settle: async (business, { scan, claim }, outcome, version) => {
      if (outcome.kind === 'deferred')
        return await done(business, DEFER, [business, scan, claim, outcome.reason]);
      return await done(business, LAND, [
        business,
        scan,
        claim,
        outcome.kind,
        outcome.kind === 'refused' ? outcome.reason : null,
        outcome.seenBytes,
        outcome.seenDigest,
        outcome.seenTag,
        version.name,
        version.signaturesAt.toISOString(),
      ]);
    },
    beat: async (version, selfTest) => {
      if (!(await done(any, BEAT, [version.name, version.signaturesAt.toISOString(), selfTest])))
        throw new Error('the heartbeat was not taken');
    },
    loginProblem: async () => {
      const login = await ask<{ powers: boolean; groups: string }>(any, LOGIN, []);
      return login?.powers === false && login.groups === SCANNER_ROLE
        ? undefined
        : `DATABASE_FILE_SCANNER_URL is not a login of ${SCANNER_ROLE} alone`;
    },
  };
}

/** One connection: the scanner has one file in hand at a time. */
export const connectScanner = (url: string): Database =>
  connect(url, { source: 'file-scanner', max: 1 });
