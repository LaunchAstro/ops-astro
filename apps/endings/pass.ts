// SPDX-License-Identifier: AGPL-3.0-only
//
// C58's endings loop, one pass and its settings (ORCH46 ruling B, ORCH47),
// C59's factor resets beside the endings (ORCH65-Q3), #1734's logins owed
// for accepted invitations, and ended client logins' addresses given up.
// Hosted retries send recorded job IDs to the Edge Function (`hosted-pass.ts`), with no owner's
// login; only loopback tests hold a key, and an owner's login beside it. That login reads
// across businesses (business ids with an owed ending, and whether a login is
// live elsewhere) and nothing else; each business's endings are read, settled
// and stamped on the application login, inside that business's tenancy.

import {
  isBusinessId,
  loginLiveElsewhere,
  type AdminConnection,
  type Database,
} from '../../packages/core-records/src/index.ts';
import {
  addressReleaseOwed,
  releaseEndedAddresses,
  settleAccessEndings,
  settleFactorResets,
  settleLoginProvisions,
  type LoginProvider,
} from '../../packages/core-commands/src/index.ts';
import { createAuthAdminClient, type AuthAdminClient } from '../api/auth-admin-client.ts';
import { providerAdminKey } from '../api/auth/provider-logins.ts';

/** How often the loop retries the provider steps an access ending owes. */
export const ACCESS_ENDING_RETRY_SECONDS = 60;

/**
 * What a hosted worker must not hold: the owner's database login, which it
 * needs for nothing, and the provider's keys, the Edge Function's alone.
 */
const NEVER_HOSTED = [
  ['DATABASE_ADMIN_URL', 'does not belong on a hosted worker: set DATABASE_LOOKUP_URL instead.'],
  ['SUPABASE_SERVICE_KEY', 'belongs only in the auth-admin Edge Function.'],
  ['SUPABASE_SERVICE_ROLE_KEY', 'belongs only in the auth-admin Edge Function.'],
] as const;

/**
 * The loop's settings, checked before anything connects: each one present,
 * each database setting a connection string postgres.js reads as written, and
 * a key the issuer may be sent (https, or loopback). On a loopback issuer the
 * second database login is the owner's, and both databases must be on this
 * machine too: an issuer set wrongly on a hosted worker never makes it a local
 * one. Hosted it is the business lookup's, the owner's is refused, and a
 * database elsewhere is reached over TLS alone. A problem names the setting,
 * never a value.
 */
export function endingsSettings(
  environment: Readonly<Record<string, string | undefined>>,
):
  | { readonly ok: true; readonly kind: 'local'; readonly adminKey: () => Promise<string> }
  | { readonly ok: true; readonly kind: 'hosted'; readonly authAdmin: AuthAdminClient }
  | { readonly ok: false; readonly problem: string } {
  const issuer = environment['GOTRUE_URL'] ?? '';
  const parsed = URL.parse(issuer);
  if (issuer !== '' && parsed === null) {
    return { ok: false, problem: 'GOTRUE_URL must name the auth issuer.' };
  }
  const local = parsed?.hostname === '127.0.0.1' && parsed.protocol === 'http:';
  const logins = ['DATABASE_URL', local ? 'DATABASE_ADMIN_URL' : 'DATABASE_LOOKUP_URL'];
  const missing = [...logins, 'GOTRUE_URL'].filter((name) => (environment[name] ?? '') === '');
  if (missing.length > 0) return { ok: false, problem: `set ${missing.join(', ')}` };
  for (const name of logins) {
    if (!readAsWritten(environment[name] as string)) {
      return { ok: false, problem: `${name} is not a postgres connection string with one host` };
    }
    const wrong = placedWrong(environment[name] as string, local);
    if (wrong !== undefined) return { ok: false, problem: `${name} ${wrong}` };
  }
  if (local) {
    const adminKey = providerAdminKey(environment, '/nonexistent');
    return adminKey === undefined
      ? { ok: false, problem: 'Local tests need SUPABASE_SERVICE_KEY.' }
      : { ok: true, kind: 'local', adminKey };
  }
  for (const [name, why] of NEVER_HOSTED) {
    if (environment[name]) return { ok: false, problem: `${name} ${why}` };
  }
  try {
    return {
      ok: true,
      kind: 'hosted',
      authAdmin: createAuthAdminClient(issuer, environment['AUTH_ADMIN_SECRET'] ?? ''),
    };
  } catch {
    return { ok: false, problem: 'Set the hosted GOTRUE_URL and AUTH_ADMIN_SECRET.' };
  }
}

const HERE = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Why a database at this address does not go with the issuer: elsewhere beside a loopback one, or elsewhere without TLS. */
function placedWrong(address: string, local: boolean): string | undefined {
  const url = new URL(address);
  if (HERE.has(url.hostname)) return undefined;
  if (local) return 'is on another machine, while GOTRUE_URL is on this one.';
  // Named once: of two, the driver goes by the last and the eye by the first.
  const [mode = '', ...more] = url.searchParams.getAll('sslmode');
  const encrypted = more.length === 0 && (mode === 'require' || mode === 'verify-full');
  return encrypted ? undefined : 'needs sslmode=require, once.';
}

/**
 * Whether postgres.js reads `raw` as the URL parser does: its host (the text
 * after the first `@`, decoded) is the URL's, with no comma anywhere before
 * it. Otherwise part of a password could be taken for a host.
 */
function readAsWritten(raw: string): boolean {
  let url: URL;
  let host: string;
  const authority = raw.slice(raw.indexOf('://') + 3).split(/[?/]/u)[0] ?? '';
  try {
    url = new URL(raw);
    host = decodeURIComponent(authority.slice(authority.indexOf('@') + 1));
  } catch {
    return false;
  }
  const scheme = url.protocol === 'postgres:' || url.protocol === 'postgresql:';
  return scheme && host === url.host && !host.includes(',') && !authority.includes(',');
}

/** A pass's backlog, everything still owed, and how many rows it left owed on a fault. */
export interface PassCount {
  readonly owed: number;
  readonly faults: number;
}

/**
 * One retry pass (C58), the endings loop's: every business with an access ending that still owes
 * the provider a step, each settled under its own tenancy. The owner's
 * connection reads business ids and nothing else; the endings themselves are
 * read and stamped on the application connection, inside the business.
 * Answers how many endings still owe a step, one another retry holds included.
 */
export async function retryAccessEndings(
  admin: AdminConnection,
  database: Database,
  logins: LoginProvider,
  /** A test's shorter claim; the settle's own otherwise. */
  claimSeconds?: number,
): Promise<number> {
  return (await accessEndingsPass(admin, database, logins, claimSeconds)).owed;
}

async function accessEndingsPass(
  admin: AdminConnection,
  database: Database,
  logins: LoginProvider,
  claimSeconds?: number,
): Promise<PassCount> {
  const rows = await admin.execute<{ readonly business_id: string }>(
    `select distinct business_id from public.access_endings
      where sessions_ended_at is null or login_deactivated_at is null`,
  );
  let owed = 0;
  let faults = 0;
  for (const row of rows) {
    if (!isBusinessId(row.business_id)) continue;
    const business = row.business_id;
    const settle = settleAccessEndings(database, business, logins, {
      sharedElsewhere: async (subject) => await loginLiveElsewhere(admin, subject, business),
      ...(claimSeconds === undefined ? {} : { claimSeconds }),
    });
    // eslint-disable-next-line no-await-in-loop -- one business at a time, each under its own tenancy
    const report = await settle;
    owed += report.owed;
    faults += report.faults;
  }
  return { owed, faults };
}

/**
 * One retry pass over C59's factor resets (ORCH65-Q3), as over the endings:
 * the owner's connection reads the business ids with a reset owed and
 * nothing else; each business's resets are claimed, sent and stamped on the
 * application connection, inside the business. Answers how many still owe,
 * one another settle holds included, and how many it asked ended on a fault.
 */
export async function retryFactorResets(
  admin: AdminConnection,
  database: Database,
  logins: LoginProvider,
  claimSeconds?: number,
): Promise<PassCount> {
  const rows = await admin.execute<{ readonly business_id: string }>(
    'select distinct business_id from public.factor_resets where done_at is null',
  );
  let owed = 0;
  let faults = 0;
  for (const row of rows) {
    if (!isBusinessId(row.business_id)) continue;
    const options = claimSeconds === undefined ? {} : { claimSeconds };
    // eslint-disable-next-line no-await-in-loop -- one business at a time, each under its own tenancy
    const report = await settleFactorResets(database, row.business_id, logins, options);
    owed += report.owed;
    faults += report.faults;
  }
  return { owed, faults };
}

/**
 * #1734: one pass over the logins accepted invitations owe, as over the
 * resets: the owner's connection reads the business ids with a login owed and
 * nothing else; each business's rows are claimed, made and stamped on the
 * application connection, inside the business.
 */
export async function retryLoginProvisions(
  admin: AdminConnection,
  database: Database,
  logins: LoginProvider,
  claimSeconds?: number,
): Promise<PassCount> {
  const rows = await admin.execute<{ readonly business_id: string }>(
    "select distinct business_id from public.login_provisions where state = 'owed'",
  );
  let owed = 0;
  let faults = 0;
  for (const row of rows) {
    if (!isBusinessId(row.business_id)) continue;
    const options = claimSeconds === undefined ? {} : { claimSeconds };
    // eslint-disable-next-line no-await-in-loop -- one business at a time, each under its own tenancy
    const report = await settleLoginProvisions(database, row.business_id, logins, options);
    owed += report.owed;
    faults += report.faults;
  }
  return { owed, faults };
}

/**
 * One pass over the ended client logins whose address is still held, as over the provisions: the
 * owner's connection reads the business ids with one owed (by the release's own rule, which needs
 * no ending or provision still owed) and nothing else; each business's are released on the
 * application connection, inside the business (`releaseEndedAddresses`).
 */
export async function retryAddressReleases(
  admin: AdminConnection,
  database: Database,
  logins: LoginProvider,
): Promise<PassCount> {
  const rows = await admin.execute<{ readonly business_id: string }>(
    `select distinct l.business_id from public.logins l where ${addressReleaseOwed('l')}`,
  );
  let owed = 0;
  let faults = 0;
  for (const row of rows) {
    if (!isBusinessId(row.business_id)) continue;
    // eslint-disable-next-line no-await-in-loop -- one business at a time, each under its own tenancy
    const report = await releaseEndedAddresses(database, row.business_id, logins);
    owed += report.owed;
    faults += report.faults;
  }
  return { owed, faults };
}

/**
 * The endings loop's pass: the access endings, the factor resets, the logins owed for accepted
 * invitations, then the ended client logins' addresses, last, once their endings are stamped and
 * their makes cancelled. A
 * fault on any step it asked, or an ending's login lock not taken in time,
 * fails the pass (`--once` exits 1).
 */
export async function retryOwedSteps(
  admin: AdminConnection,
  database: Database,
  logins: LoginProvider,
  claimSeconds?: number,
): Promise<PassCount> {
  const endings = await accessEndingsPass(admin, database, logins, claimSeconds);
  const resets = await retryFactorResets(admin, database, logins, claimSeconds);
  const provisions = await retryLoginProvisions(admin, database, logins, claimSeconds);
  const addresses = await retryAddressReleases(admin, database, logins);
  return {
    owed: endings.owed + resets.owed + provisions.owed + addresses.owed,
    faults: endings.faults + resets.faults + provisions.faults + addresses.faults,
  };
}
