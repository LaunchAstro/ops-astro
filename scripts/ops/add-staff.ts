// SPDX-License-Identifier: AGPL-3.0-only
//
// Staff admitted by an operator while invitation mail is off (#1549, #3276,
// #3417). Production's tool alone, as the bootstrap is: before anything
// connects it refuses either database address on staging's project or on any
// project but production's, or without TLS, and a sign-in address on any
// other project. The decisions are in its parts; `add-staff.mjs` runs them.
//
// - `admit` (add-staff-admit.ts): a resumable admission. The business, the
//   authoriser and the address are judged and a receipt reserved before the
//   provider user is made; a rerun for the same address resumes it.
// - `reconcile` (add-staff-reconcile.ts): the correction for a staff login the
//   first version made without a confirmed address, receipt or audit.
//
// `--granted-by-person` names who authorised the act. They must be a staff
// member who signs in here, holding `access:share` and `access:manage` over
// the whole business; the login's link and the grants name their acting
// identity. Nothing printed carries a password, a key or an address.

import { parseArgs } from 'node:util';
import { connect, connectAsAdmin } from '../../packages/core-records/src/index.ts';
import { admitStaff, type Admission } from './add-staff-admit.ts';
import { businessByKey, type At, type Staffing } from './add-staff-judge.ts';
import { gotrueProvider, type StaffProvider } from './add-staff-provider.ts';
import { reconcileStaff, type Correction } from './add-staff-reconcile.ts';
import { requireProductionDatabase } from './production-bootstrap.ts';
import { signInProject } from './sign-in-address.ts';
import { projectRefs, Refusal } from './staging-reset.ts';

type Environment = Readonly<Record<string, string | undefined>>;

export type StaffAct =
  ({ readonly act: 'admit' } & Admission) | ({ readonly act: 'reconcile' } & Correction);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u;
const USAGE =
  'name the act: admit --business-key <key> --name <name> --email <address> ' +
  '--granted-by-person <person id> [--dry-run], or reconcile --business-key <key> ' +
  '--email <address> --subject <sign-in id> --granted-by-person <person id> [--dry-run]';
const OPTIONS = {
  'business-key': { type: 'string' },
  name: { type: 'string' },
  email: { type: 'string' },
  subject: { type: 'string' },
  'granted-by-person': { type: 'string' },
  'dry-run': { type: 'boolean' },
} as const;

/** The test-only mark (tests/support/plaintext-at-loopback.mjs); no setting reaches it. */
const atLoopback = (): boolean =>
  Reflect.get(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback')) === true;

/** Every address on production's project, by setting and never by value. */
function productionOnly(environment: Environment): void {
  for (const name of ['DATABASE_ADMIN_URL', 'DATABASE_URL'])
    requireProductionDatabase(environment, name);
  const { ref } = projectRefs(environment, true);
  const gotrue = environment['GOTRUE_URL'] ?? '';
  if (gotrue === '') throw new Refusal('GOTRUE_URL is not set');
  // A loopback stand-in serves a test alone.
  if ((signInProject(gotrue) ?? (atLoopback() ? ref : '')) !== ref)
    throw new Refusal("GOTRUE_URL is not production's project");
  if ((environment['SUPABASE_SERVICE_KEY'] ?? '') === '')
    throw new Refusal('SUPABASE_SERVICE_KEY is not set');
}

/** The act, or the refusal made before connecting. */
export function staffInput(environment: Environment, args: readonly string[]): StaffAct {
  let parsed;
  try {
    parsed = parseArgs({ args: [...args], allowPositionals: true, options: OPTIONS, strict: true });
  } catch {
    throw new Refusal(USAGE);
  }
  const { positionals, values } = parsed;
  const [act] = positionals;
  if (positionals.length !== 1 || (act !== 'admit' && act !== 'reconcile'))
    throw new Refusal(USAGE);
  const text = (name: keyof typeof OPTIONS): string => {
    const value = values[name];
    return typeof value === 'string' ? value.trim() : '';
  };
  const businessKey = text('business-key');
  if (businessKey === '') throw new Refusal('--business-key is not set');
  const address = text('email');
  if (!ADDRESS.test(address)) throw new Refusal('--email is not an address');
  const grantedBy = text('granted-by-person').toLowerCase();
  if (!UUID.test(grantedBy)) throw new Refusal('--granted-by-person is not a person id');
  const dryRun = values['dry-run'] === true;
  productionOnly(environment);
  if (act === 'admit') {
    const name = text('name');
    if (name === '' || name.length > 200) throw new Refusal('--name is not a name');
    if (values.subject !== undefined)
      throw new Refusal('admit makes its own sign-in: --subject is for reconcile');
    return { act, businessKey, address, name, grantedBy, dryRun };
  }
  const subject = text('subject').toLowerCase();
  if (!UUID.test(subject)) throw new Refusal('--subject is not a sign-in id');
  if (values.name !== undefined) throw new Refusal('reconcile keeps the name: --name is for admit');
  return { act, businessKey, address, subject, grantedBy, dryRun };
}

/** The addresses as connected: a test's throwaway server serves no TLS. */
function reached(environment: Environment): Readonly<Record<string, string>> {
  const plain = Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  if (!atLoopback()) return plain;
  for (const name of ['DATABASE_ADMIN_URL', 'DATABASE_URL']) {
    const url = new URL(plain[name] ?? '');
    url.searchParams.set('sslmode', 'disable');
    plain[name] = url.toString();
  }
  return plain;
}

/** Why a run stopped, naming a database error by its code alone, never its words. */
function stopped(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  const named = typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code) ? ` (${code})` : '';
  return `add-staff: stopped${named}. Nothing of the failed step was kept; run the same line again to resume.`;
}

async function perform(run: Staffing, staff: StaffAct, options: Options): Promise<string> {
  const said = staff.dryRun ? 'dry run passed, nothing was kept' : 'done';
  if (staff.act === 'reconcile') {
    const { receipt, already } = await reconcileStaff(run, staff, options.provider);
    if (already)
      return `add-staff: already reconciled: login ${receipt.login_id ?? ''} has its confirmed address (receipt ${receipt.id}). Nothing was written.`;
    return (
      `add-staff: reconcile ${said}: person ${receipt.person_id ?? ''}, login ${receipt.login_id ?? ''}: ` +
      `confirmed address (source operator), receipt ${receipt.id}, 1 audit event (operator.staff_reconcile).`
    );
  }
  const made = await admitStaff(run, staff, options);
  const { receipt } = made;
  if (made.already)
    return `add-staff: already admitted: ${staff.name} is login ${receipt.login_id ?? ''} (receipt ${receipt.id}). Nothing was written.`;
  return (
    `add-staff: admit ${said}: ${staff.name} is person ${receipt.person_id ?? ''}, login ${receipt.login_id ?? ''}, ` +
    `a member with ${made.grants} staff grants and a confirmed address (source operator); ` +
    `receipt ${receipt.id}; 3 audit events (operator.staff_admit, login.create, access.grant_preset).`
  );
}

export interface Options {
  /** The new staff member's password, read from custody once; never an argument. */
  readonly password: () => string;
  readonly provider: StaffProvider;
  readonly at: At;
}

/** The whole run: its exit status and what it prints. */
export async function runAddStaff(
  environment: Environment,
  args: readonly string[],
  given: Partial<Options> & Pick<Options, 'password'>,
): Promise<{ status: 0 | 1; lines: string[] }> {
  let staff: StaffAct;
  try {
    staff = staffInput(environment, args);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { status: 1, lines: [`add-staff: refused: ${error.message}. Nothing was done.`] };
  }
  const env = reached(environment);
  const options: Options = {
    password: given.password,
    provider: given.provider ?? gotrueProvider(env),
    at: given.at ?? (async () => {}),
  };
  const admin = connectAsAdmin(env['DATABASE_ADMIN_URL'] ?? '', { source: 'add-staff' });
  const runtime = connect(env['DATABASE_URL'] ?? '', { source: 'runtime' });
  try {
    const businessId = await businessByKey(admin, staff.businessKey);
    const line = await perform({ admin, runtime, businessId }, staff, options);
    return { status: 0, lines: [line] };
  } catch (error) {
    if (error instanceof Refusal)
      return {
        status: 1,
        lines: [`add-staff: refused: ${error.message}. Nothing more was written.`],
      };
    return { status: 1, lines: [stopped(error)] };
  } finally {
    await Promise.all([admin.close(), runtime.close()]);
  }
}
