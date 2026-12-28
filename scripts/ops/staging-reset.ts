// SPDX-License-Identifier: AGPL-3.0-only
//
// Which Supabase project an address belongs to, asked before anything connects
// by production's deploy, backup, first set-up and logins, by the agent logins
// and by the security scan's login. The file keeps the name of the staging
// reset, which it was written for and which is gone.
//
// A database host is only a project's own direct host,
// `db.<reference>.supabase.co`, or Supabase's pooler in Sydney, which picks the
// project by the login's `<login>.<reference>`; any other host is refused,
// whatever its login says. A refusal names the setting and never prints an
// address, a password, a key or a reference.

export class Refusal extends Error {}

/** The provider's list, read this many sign-ins a page. */
const PAGE = 200;

type ProviderCall = (path: string, method: string) => Promise<{ body?: unknown }>;

/**
 * A sign-in's id from the provider's list, read page by page to the end: a
 * short page is the last. A page that repeats the one before means the list
 * is not moving, so the search ends there rather than reading it again.
 */
export async function listedId(call: ProviderCall, email: string): Promise<unknown> {
  let previous: unknown;
  for (let page = 1; ; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another, until it is found
    const listed = await call(`/admin/users?page=${page}&per_page=${PAGE}`, 'GET');
    const { users } = (listed.body ?? {}) as { users?: unknown };
    const list = Array.isArray(users) ? (users as { email?: unknown; id?: unknown }[]) : [];
    const found = list.find((user) => user.email === email);
    if (found !== undefined || list.length < PAGE || list[0]?.id === previous) return found?.id;
    previous = list[0]?.id;
  }
}

const REF = /^[a-z]{20}$/u;
/** Supabase's shared pooler in Sydney, the projects' region (NATHAN-SUPABASE-FREE). */
export const POOLER: RegExp = /^aws-[0-9]+-ap-southeast-2\.pooler\.supabase\.com$/u;
type Environment = Readonly<Record<string, string | undefined>>;

function setting(environment: Environment, name: string): string {
  const value = environment[name] ?? '';
  if (value === '') throw new Refusal(`${name} is not set`);
  return value;
}

/**
 * The run's own project reference, and the other environment's: staging's run
 * needs production's only once it is set; production's always needs staging's,
 * so each refuses the other's project. Named by setting, never by value.
 */
export function projectRefs(
  environment: Environment,
  production: boolean,
): { own: string; other: string; ref: string; otherRef: string } {
  const [own, other] = production ? ['production', 'staging'] : ['staging', 'production'];
  const ownSetting = `${own.toUpperCase()}_PROJECT_REF`;
  const otherSetting = `${other.toUpperCase()}_PROJECT_REF`;
  const ref = setting(environment, ownSetting);
  if (!REF.test(ref)) throw new Refusal(`${ownSetting} is not a project reference`);
  const otherRef = production
    ? setting(environment, otherSetting)
    : (environment[otherSetting] ?? '');
  if (otherRef !== '' && !REF.test(otherRef))
    throw new Refusal(`${otherSetting} is not a project reference`);
  if (otherRef === ref) throw new Refusal(`${ownSetting} is ${other}'s`);
  return { own, other, ref, otherRef };
}

/**
 * Why the database address in `name` is not production's: on staging's
 * project, or on any but production's (PRODUCTION_PROJECT_REF,
 * STAGING_PROJECT_REF). Named by setting, never by value.
 */
export function productionAddressRefusal(
  environment: Environment,
  name = 'DATABASE_ADMIN_URL',
): string | undefined {
  try {
    const { other, ref, otherRef } = projectRefs(environment, true);
    const project = databaseProject(name, environment[name] ?? '');
    if (project === otherRef) return `${name} reaches ${other}'s project`;
    return project === ref ? undefined : `${name} is not production's project`;
  } catch (error) {
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}

/** The project a database address reaches, read from its login or its direct host. */
export function databaseProject(name: string, value: string): string {
  const url = URL.parse(value);
  if (url === null || !['postgres:', 'postgresql:'].includes(url.protocol))
    throw new Refusal(`${name} is not a database address`);
  // A host or login named in the query would override the one judged here. Read
  // decoded, as the driver reads it: `%75ser` is `user`.
  if ([...url.searchParams.keys()].some((key) => /^(?:host|hostaddr|port|user)$/iu.test(key)))
    throw new Refusal(`${name} names its host twice`);
  const host = url.hostname.toLowerCase();
  // One named host: the driver falls back to PGHOST for none and tries a list in turn.
  if (!/^[a-z0-9][a-z0-9.-]*$/u.test(host)) throw new Refusal(`${name} names no one host`);
  // And the one the driver reads: postgres.js takes the authority after its first `@`,
  // decoded, as a comma list, where this parser takes the last `@` (postgres/src/index.js).
  const authority = value.slice(value.indexOf('://') + 3).split(/[?/]/u)[0] ?? '';
  let driverHost = '';
  try {
    driverHost = decodeURIComponent(authority.slice(authority.indexOf('@') + 1));
  } catch {
    throw new Refusal(`${name} is not a database address`);
  }
  if (driverHost.toLowerCase() !== url.host.toLowerCase())
    throw new Refusal(`${name} names no one host`);
  let user = '';
  try {
    user = decodeURIComponent(url.username);
  } catch {
    throw new Refusal(`${name} is not a database address`);
  }
  // One dot: the pooler must read the same reference from the login as this does.
  const login = /^[^.]+\.([a-z]{20})$/u.exec(user)?.[1];
  const direct = /^db\.([a-z]{20})\.supabase\.co$/u.exec(host)?.[1];
  if (direct !== undefined && (login === undefined || login === direct)) return direct;
  // Only the pooler routes by the login: anywhere else a login's reference proves nothing.
  if (direct === undefined && !POOLER.test(host))
    throw new Refusal(`${name} is not a Supabase database host`);
  if (login === undefined || direct !== undefined)
    throw new Refusal(`${name} names no one project (its login must be <login>.<reference>)`);
  return login;
}
