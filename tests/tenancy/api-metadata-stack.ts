// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import postgres from 'postgres';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { ENSURE_APPLICATION_ROLE } from '../support/migrated-template.ts';
import { migrate } from '../../packages/core-records/src/tenancy/migrate.ts';

const PG_IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.134';
const REST_IMAGE = 'postgrest/postgrest:v14.18';
const PSQL = ['psql', '-X', '-U', 'supabase_admin', '-v', 'ON_ERROR_STOP=1'];
export const API_ROLES = ['anon', 'authenticated', 'service_role'] as const;
export type ApiRole = (typeof API_ROLES)[number];

// Credentials enter on stdin or named environment variables, never command arguments.
const docker = (args: string[], input?: string, env: NodeJS.ProcessEnv = process.env) => {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      input,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 30_000,
    }).trim();
  } catch {
    throw new Error(`metadata fixture: docker ${args[0]} failed; no command output retained`);
  }
};

export interface MetadataStack {
  readonly name: string;
  readonly migrations: readonly string[];
  readonly sql: ReturnType<typeof postgres>;
  http(role: ApiRole, path: string, query?: string): Promise<{ status: number; body: unknown }>;
  asRole(role: ApiRole, query: string): Promise<readonly Record<string, unknown>[]>;
  stop(): Promise<void>;
}

// oxlint-disable-next-line max-lines-per-function -- one disposable stack owns every resource through cleanup
export async function metadataStack(): Promise<MetadataStack> {
  const name = `api_metadata_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const pgContainer = `${name}_pg`;
  const restContainer = `${name}_rest`;
  const password = randomBytes(24).toString('hex');
  const jwtSecret = randomBytes(32).toString('hex');
  let sql: ReturnType<typeof postgres> | undefined;
  let pgStarted = false;
  let restStarted = false;

  const stop = async () => {
    try {
      await sql?.end({ timeout: 5 });
    } finally {
      try {
        if (restStarted) docker(['rm', '-f', restContainer]);
      } finally {
        if (pgStarted) docker(['rm', '-fv', pgContainer]);
      }
    }
  };

  try {
    // Never pull or use a caller's database. An absent cached image is a NON-RUN.
    for (const image of [PG_IMAGE, REST_IMAGE]) docker(['image', 'inspect', image]);
    docker(
      [
        'run',
        '--pull=never',
        '-d',
        '--name',
        pgContainer,
        '-p',
        '127.0.0.1::5432',
        '-p',
        '127.0.0.1::3000',
        '-e',
        'POSTGRES_PASSWORD',
        PG_IMAGE,
      ],
      undefined,
      { ...process.env, POSTGRES_PASSWORD: password },
    );
    pgStarted = true;
    let ready = false;
    for (let attempt = 0; attempt < 90; attempt++) {
      try {
        docker([
          'exec',
          pgContainer,
          'pg_isready',
          '-h',
          '127.0.0.1',
          '-U',
          'supabase_admin',
          '-d',
          'postgres',
        ]);
        ready = true;
        break;
      } catch {
        // oxlint-disable-next-line no-await-in-loop -- bounded readiness poll
        await setTimeout(1_000);
      }
    }
    if (!ready) throw new Error('metadata fixture: database NON-RUN, startup timed out');
    docker(
      ['exec', '-i', pgContainer, ...PSQL, '-d', 'postgres'],
      `alter role postgres password '${password}'; create database ${name} owner postgres;\n`,
    );
    const ports = JSON.parse(
      docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', pgContainer]),
    ) as Record<string, { HostPort: string }[]>;
    const pgPort = ports['5432/tcp']?.[0]?.HostPort;
    const restPort = ports['3000/tcp']?.[0]?.HostPort;
    if (pgPort === undefined || restPort === undefined)
      throw new Error('metadata fixture: ports absent');
    const url = `postgresql://postgres:${password}@127.0.0.1:${pgPort}/${name}`;
    sql = postgres(url, { max: 1, idle_timeout: 0, onnotice() {} });
    const reader = sql;
    await reader.unsafe(ENSURE_APPLICATION_ROLE);
    docker(
      ['exec', '-i', pgContainer, ...PSQL, '-d', name],
      readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8') +
        'grant usage on schema realtime to postgres with grant option; grant all on realtime.messages to postgres with grant option;',
    );
    await reader.unsafe(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
      end $$;
      grant anon, authenticated, service_role to postgres;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
      alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    `);
    const admin = connectAsAdmin(url);
    let migrations: readonly string[];
    try {
      migrations = (await migrate(admin, 'migrations')).applied;
    } finally {
      await admin.close();
    }
    const [owner] = await reader<
      { rolsuper: boolean }[]
    >`select rolsuper from pg_roles where rolname = current_user`;
    if (owner?.rolsuper !== false)
      throw new Error('metadata fixture: migrating owner must be a non-superuser');

    await reader.unsafe(`
      create schema metadata_probe;
      create schema metadata_hidden;
      create schema graphql_public;
      create extension pg_graphql;
      create type metadata_probe.probe_enum as enum ('EnumSyntheticMarker');
      create table metadata_probe.object_synthetic_marker (
        id int primary key,
        column_synthetic_marker text default 'DefaultSyntheticMarker',
        state metadata_probe.probe_enum,
        constraint check_synthetic_marker check (column_synthetic_marker <> 'CheckSyntheticMarker')
      );
      insert into metadata_probe.object_synthetic_marker(id) values (1);
      alter table metadata_probe.object_synthetic_marker enable row level security;
      create policy deny_rows on metadata_probe.object_synthetic_marker using (column_synthetic_marker <> 'PolicyExpressionSyntheticMarker' and false);
      create index index_probe on metadata_probe.object_synthetic_marker ((lower(column_synthetic_marker || 'IndexExpressionSyntheticMarker')));
      create view metadata_probe.view_probe as select 'ViewDefinitionSyntheticMarker'::text as value;
      create cast (metadata_probe.probe_enum as text) with inout as assignment;
      comment on cast (metadata_probe.probe_enum as text) is 'CastDescriptionSyntheticMarker';
      create table metadata_hidden.hidden_synthetic_marker(id int);
      create function metadata_probe.routine_synthetic_marker(argument_synthetic_marker text default 'RoutineDefaultSyntheticMarker')
        returns text language sql as $$select 'BodySyntheticMarker'::text$$;
      revoke all on metadata_probe.object_synthetic_marker from public, anon, authenticated, service_role;
      alter function metadata_probe.routine_synthetic_marker(text) set application_name = 'RoutineSettingSyntheticMarker';
      revoke all on function metadata_probe.routine_synthetic_marker(text) from public, anon, authenticated, service_role;
      grant usage on schema metadata_probe, graphql_public to anon, authenticated, service_role;
      create role ${name}_shared nologin;
      comment on role ${name}_shared is 'RoleDescriptionSyntheticMarker';
      alter role ${name}_shared set application_name = 'RoleSettingSyntheticMarker';
      comment on database ${name} is 'DatabaseDescriptionSyntheticMarker';
      comment on extension pg_graphql is 'ExtensionDescriptionSyntheticMarker';
      create function metadata_probe.catalogue_metadata() returns jsonb language sql stable as $$
        select jsonb_build_object(
          'column_default', (select pg_get_expr(adbin,adrelid) from pg_attrdef where adrelid='metadata_probe.object_synthetic_marker'::regclass limit 1),
          'enum_labels', (select jsonb_agg(enumlabel) from pg_enum where enumtypid='metadata_probe.probe_enum'::regtype),
          'role_description', (select shobj_description(oid,'pg_authid') from pg_roles where rolname='${name}_shared')
        )
      $$;
      grant execute on function metadata_probe.catalogue_metadata() to anon, authenticated, service_role;
      create function graphql_public.graphql(query text) returns jsonb language sql as $$ select graphql.resolve(query) $$;
      grant execute on function graphql_public.graphql(text) to anon, authenticated, service_role;
      comment on schema metadata_probe is '@graphql({"inflect_names": true})';
    `);
    // The extension belongs to supabase_admin on this image. Only the fixture's
    // superuser prepares its USAGE grant; plants and all observations use postgres/API roles.
    docker(
      ['exec', '-i', pgContainer, ...PSQL, '-d', name],
      'grant usage on schema graphql to anon, authenticated, service_role; grant execute on function graphql.resolve(text, jsonb, text, jsonb) to anon, authenticated, service_role;\n',
    );
    docker(
      [
        'run',
        '--pull=never',
        '-d',
        '--name',
        restContainer,
        '--network',
        `container:${pgContainer}`,
        '-e',
        'PGRST_DB_URI',
        '-e',
        'PGRST_JWT_SECRET',
        '-e',
        'PGRST_DB_SCHEMAS=metadata_probe,graphql_public',
        '-e',
        'PGRST_DB_EXTRA_SEARCH_PATH=metadata_probe,graphql,public',
        '-e',
        'PGRST_DB_ANON_ROLE=anon',
        '-e',
        'PGRST_OPENAPI_MODE=follow-privileges',
        REST_IMAGE,
      ],
      undefined,
      {
        ...process.env,
        PGRST_DB_URI: `postgresql://postgres:${password}@127.0.0.1:5432/${name}`,
        PGRST_JWT_SECRET: jwtSecret,
      },
    );
    restStarted = true;
    const token = (role: ApiRole) => {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
        'base64url',
      );
      const payload = Buffer.from(
        JSON.stringify({ role, exp: Math.floor(Date.now() / 1000) + 600 }),
      ).toString('base64url');
      return `${header}.${payload}.${createHmac('sha256', jwtSecret).update(`${header}.${payload}`).digest('base64url')}`;
    };
    const http = async (role: ApiRole, path: string, query?: string) => {
      const response = await fetch(`http://127.0.0.1:${restPort}${path}`, {
        method: query === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${token(role)}`,
          'Content-Type': 'application/json',
          ...(query === undefined ? {} : { 'Content-Profile': 'graphql_public' }),
        },
        ...(query === undefined ? {} : { body: JSON.stringify({ query }) }),
        signal: AbortSignal.timeout(5_000),
      });
      return { status: response.status, body: (await response.json()) as unknown };
    };
    await waitUntil(async () => {
      try {
        return (await http('anon', '/')).status === 200;
      } catch {
        return false;
      }
    });
    const asRole = (role: ApiRole, query: string) =>
      reader.begin(async (tx) => {
        await tx.unsafe(`set local role ${role}`);
        const [identity] = await tx<
          { role: string; rolsuper: boolean }[]
        >`select current_user as role, rolsuper from pg_roles where rolname = current_user`;
        if (identity?.role !== role || identity.rolsuper)
          throw new Error('metadata fixture: API role identity mismatch');
        return await tx.unsafe(query);
      });
    return { name, migrations, sql: reader, http, asRole, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function waitUntil(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- observe each fresh cache state before retrying
    if (await check()) return;
    // oxlint-disable-next-line no-await-in-loop -- bounded cache poll
    await setTimeout(100);
  }
  throw new Error('metadata fixture: HTTP cache did not reach the expected state');
}
