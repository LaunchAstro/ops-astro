// SPDX-License-Identifier: AGPL-3.0-only
//
// The staff tool's world (add-staff*.test.ts): a migrated database reached as
// production's project through the Sydney pooler's name (moved to loopback by
// pooler-at-loopback.mjs), on an admin login and a runtime login; businesses
// alpha and beta; Nora, alpha's admin holding access:share and access:manage,
// who authorises; Owen, a member holding neither; and a stand-in for the
// sign-in provider on loopback that keeps its users in memory and counts the
// ones it makes. `runStaff` runs the tool in this process.

import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { issueGrant } from '../../packages/core-records/src/authority/grants.ts';
import {
  connectAsAdmin,
  type AdminConnection,
  type TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { runAddStaff } from '../../scripts/ops/add-staff.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { TEST_ONLY_MARKER } from '../support/marker.ts';
import {
  insertActor,
  insertBusiness,
  insertLogin,
  insertMapping,
  insertMembership,
  insertPerson,
} from '../identity/fixture.ts';
import { POOLER, projectRef } from './production-bootstrap.fixture.ts';

export const PRODUCTION: string = projectRef();
export const STAGING: string = projectRef();
export const secret = (): string => `${TEST_ONLY_MARKER}-${randomBytes(18).toString('hex')}`;

/** One user the stand-in holds. */
export interface User {
  id: string;
  email: string;
  email_confirmed_at: string | null;
  app_metadata: Record<string, unknown>;
}

/** The provider on loopback. `subjectFor` may pin the id a new user gets. */
export interface Provider {
  readonly url: string;
  readonly users: Map<string, User>;
  readonly made: string[];
  subjectFor: (email: string) => string;
  close(): Promise<void>;
}

const reply = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
};

function answer(provider: Provider, method: string, route: string, text: string) {
  const [path = '', query = ''] = route.split('?');
  if (method === 'POST' && path === '/admin/users') {
    const asked = JSON.parse(text) as { email: string; app_metadata?: Record<string, unknown> };
    if ([...provider.users.values()].some((user) => user.email === asked.email))
      return [422, { code: 'email_exists' }] as const;
    const user: User = {
      id: provider.subjectFor(asked.email),
      email: asked.email,
      email_confirmed_at: new Date().toISOString(),
      app_metadata: asked.app_metadata ?? {},
    };
    provider.users.set(user.id, user);
    provider.made.push(user.id);
    return [200, user] as const;
  }
  if (method === 'GET' && path === '/admin/users') {
    const page = Number(new URLSearchParams(query).get('page') ?? '1');
    return [200, { users: page === 1 ? [...provider.users.values()] : [] }] as const;
  }
  const one = /^\/admin\/users\/([0-9a-f-]{36})$/u.exec(path)?.[1];
  if (method === 'GET' && one !== undefined) {
    const user = provider.users.get(one);
    return user === undefined ? ([404, {}] as const) : ([200, user] as const);
  }
  return [404, {}] as const;
}

async function serveProvider(): Promise<Provider> {
  const users = new Map<string, User>();
  const holder: { provider?: Provider } = {};
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    request.on('end', () => {
      const route = (request.url ?? '').replace(/^\/auth\/v1/u, '');
      const [status, body] = holder.provider
        ? answer(holder.provider, request.method ?? '', route, text)
        : [503, {}];
      reply(response, status, body);
    });
  });
  for (let port = 54750; port < 54760; port += 1) {
    // oxlint-disable-next-line no-await-in-loop -- the first of this suite's ten ports that is free
    const bound = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (bound) {
      holder.provider = {
        url: `http://127.0.0.1:${port}/auth/v1`,
        users,
        made: [],
        subjectFor: () => randomUUID(),
        close: () =>
          new Promise((resolve) => {
            server.close(() => resolve());
          }),
      };
      return holder.provider;
    }
  }
  throw new Error('no loopback port free for the provider');
}

/** An admin and a runtime login on production's project, as the pooler names them. */
async function poolerLogins(server: AdminConnection, serverUrl: string, database: string) {
  const [admin, runtime] = ['ad', 'rt'].map((kind) => ({
    login: `as_${kind}_${randomBytes(4).toString('hex')}.${PRODUCTION}`,
    password: secret(),
  })) as [{ login: string; password: string }, { login: string; password: string }];
  // The hosted admin owns every object; here the server's superuser did, so its stand-in is one.
  await server.execute(`create role "${admin.login}" login superuser password '${admin.password}'`);
  await server.execute(
    `create role "${runtime.login}" login password '${runtime.password}' nosuperuser nobypassrls inherit in role ops_astro_app`,
  );
  const address = ({ login, password }: { login: string; password: string }): string => {
    const url = new URL(serverUrl);
    Object.assign(url, { hostname: POOLER, username: login, password, pathname: `/${database}` });
    url.search = '?sslmode=require';
    return url.toString();
  };
  return { admin: address(admin), runtime: address(runtime), logins: [admin, runtime] };
}

async function grant(tx: TenantQuery, person: string, actor: string, action: 'share' | 'manage') {
  const issued = await issueGrant(tx, [], {
    subject: { kind: 'person', id: person },
    scope: { kind: 'business', id: null },
    collection: 'access',
    action,
    parentGrantId: null,
    grantedByActorId: actor,
  });
  if (!issued.ok) throw new Error('the authoriser grant was refused');
}

/** A staff member of `tx`'s business who signs in: their person and acting identity. */
export async function staffMember(
  tx: TenantQuery,
  name: string,
  role: 'admin' | 'member' = 'member',
): Promise<{ person: string; actor: string; login: string; subject: string }> {
  const person = await insertPerson(tx, name);
  const actor = await insertActor(tx, person);
  await insertMembership(tx, person);
  if (role === 'admin')
    await tx.query(
      `update memberships set role_key = 'admin' where business_id = $1 and person_id = $2`,
      [tx.businessId, person],
    );
  const subject = randomUUID();
  const login = await insertLogin(tx, subject);
  await insertMapping(tx, login, person, actor);
  return { person, actor, login, subject };
}

export interface World {
  readonly db: FreshDatabase;
  readonly provider: Provider;
  readonly alpha: string;
  readonly beta: string;
  readonly nora: { person: string; actor: string };
  readonly owen: { person: string; actor: string };
  readonly env: Readonly<Record<string, string>>;
  readonly secrets: readonly string[];
  close(): Promise<void>;
}

export async function makeWorld(serverUrl: string): Promise<World> {
  const db = await createFreshDatabase({ part: 'addstaff' });
  const server = connectAsAdmin(serverUrl, { source: 'harness' });
  const reach = await poolerLogins(server, serverUrl, db.name);
  const provider = await serveProvider();
  const alpha = await insertBusiness(db.app, 'alpha');
  const beta = await insertBusiness(db.app, 'beta');
  const cast = await db.app.withBusiness(alpha, async (tx) => {
    const nora = await staffMember(tx, 'Nora', 'admin');
    await grant(tx, nora.person, nora.actor, 'share');
    await grant(tx, nora.person, nora.actor, 'manage');
    const owen = await staffMember(tx, 'Owen');
    return { nora, owen };
  });
  const serviceKey = secret();
  const env = {
    PATH: process.env['PATH'] ?? '',
    PRODUCTION_PROJECT_REF: PRODUCTION,
    STAGING_PROJECT_REF: STAGING,
    DATABASE_ADMIN_URL: reach.admin,
    DATABASE_URL: reach.runtime,
    GOTRUE_URL: provider.url,
    SUPABASE_SERVICE_KEY: serviceKey,
  };
  const close = async (): Promise<void> => {
    await provider.close();
    await db.drop();
    await server.execute(
      `drop role if exists ${reach.logins.map((one) => `"${one.login}"`).join(', ')}`,
    );
    await server.close();
  };
  const secrets = [...reach.logins.map((login) => login.password), serviceKey];
  return { db, provider, alpha, beta, env, secrets, close, ...cast };
}

export interface Run {
  readonly env?: Readonly<Record<string, string>>;
  readonly password?: string;
  /** Called at each named point of the act; a throw there is a crash at that point. */
  readonly at?: (point: string) => Promise<void>;
}

/** One run of the tool, in this process: its exit status and everything it printed. */
export async function runStaff(
  world: World,
  args: readonly string[],
  run: Run = {},
): Promise<{ status: number; printed: string }> {
  const password = run.password ?? secret();
  const done = await runAddStaff({ ...world.env, ...run.env }, args, {
    password: () => password,
    ...(run.at === undefined ? {} : { at: run.at }),
  });
  return { status: done.status, printed: done.lines.join('\n') };
}

export const admitArgs = (world: World, email: string, extra: readonly string[] = []): string[] => [
  'admit',
  '--business-key',
  'alpha',
  '--name',
  'Len Example',
  '--email',
  email,
  '--granted-by-person',
  world.nora.person,
  ...extra,
];

export const reconcileArgs = (
  world: World,
  email: string,
  subject: string,
  extra: readonly string[] = [],
): string[] => [
  'reconcile',
  '--business-key',
  'alpha',
  '--email',
  email,
  '--subject',
  subject,
  '--granted-by-person',
  world.nora.person,
  ...extra,
];

export const freshAddress = (): string => `staff-${randomBytes(4).toString('hex')}@example.test`;

/** Row counts of every table the tool writes, for "nothing kept". */
export async function counts(world: World): Promise<Record<string, number>> {
  const written = 'people actors person_identifiers logins person_logins memberships grants';
  const tables = `${written} audit_events`.split(' ').map((name) => `public.${name}`);
  const out: Record<string, number> = {};
  for (const table of [...tables, 'ops.staff_provisions']) {
    // oxlint-disable-next-line no-await-in-loop -- one count after another
    const [row] = await world.db.admin.execute<{ n: number }>(
      `select count(*)::int as n from ${table}`,
    );
    out[table] = row?.n ?? -1;
  }
  return out;
}

export const receiptsOf = async (world: World): Promise<readonly Record<string, unknown>[]> =>
  await world.db.admin.execute('select * from ops.staff_provisions order by created_at');
