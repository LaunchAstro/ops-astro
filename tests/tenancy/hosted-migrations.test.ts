// SPDX-License-Identifier: AGPL-3.0-only
// #3346: the deployed prefix, then every pending migration, as hosted postgres.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { bootstrapRealtime, type HostedServices } from '../support/hosted-realtime-services.ts';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { holdProbe, probesGone, type Docker } from '../support/hosted-service-helpers.ts';
// @ts-expect-error -- shared Docker resource tracker is JavaScript
import { leakRun } from '../support/docker-leak.mjs';

import { FIRST_STORAGE_ROUTINES_CHECK, RECEIVER_CHECK } from '../support/storage-routines-check.ts';
import { plants, routinePlants, cataloguePlants } from './hosted-receiver-mutations.ts';
import { judgesStorageDefiners, proveStorageUpdate } from './hosted-storage-update.ts';

const IMAGE =
  'public.ecr.aws/supabase/postgres@sha256:7c31363a3f7434ff14945f1b8a4880e6eca8b362e197e88b87c476c77aa3cf8c';
const PLATFORM = readFileSync(new URL('../support/hosted-realtime.sql', import.meta.url), 'utf8');
// MIGFAIL1055: Supabase Storage's own routines as production carries them (the image has none).
const STORAGE = readFileSync(new URL('../support/hosted-storage.sql', import.meta.url), 'utf8');
const DEPLOYED = '20261213201527_api_roles_exposed_comments_check';
const migrations = readMigrations('migrations');
const PLANTED = `
create table if not exists realtime.subscription (id bigint generated always as identity primary key, subscription_id uuid not null, entity regclass not null);
grant usage, create on schema realtime to supabase_realtime_admin;
alter table realtime.subscription owner to supabase_realtime_admin;
grant usage on schema realtime to anon, authenticated, service_role;
set role supabase_realtime_admin;
grant select on realtime.subscription to anon, authenticated, service_role;
reset role;`;

describe('hosted migration upgrade', () => {
  it('refuses an older project before installing any pending migration', async () => {
    await hosted('old', async (admin) => {
      await applyMigrations(
        admin,
        migrations.filter(({ version }) => version <= DEPLOYED),
      );
      await expect(applyMigrations(admin, migrations)).rejects.toMatchObject({
        cause: {
          message: expect.stringContaining(
            'Hosted Realtime must delegate schema USAGE and messages SELECT',
          ),
        },
      });
      expect(
        await admin.execute('select 1 from ops.schema_migrations where version > $1', [DEPLOYED]),
      ).toEqual([]);
    });
  }, 240_000);
  it.each(['stock', 'planted'] as const)(
    'applies every pending migration with %s platform grants',
    async (mode) => {
      await hosted(mode, async (admin, asPlatform, services, databaseUrl) => {
        await proveUpgrade(admin, asPlatform);
        refusesReachableReceiver(asPlatform);
        judgesStorageDefiners(asPlatform);
        if (services === undefined || databaseUrl === undefined)
          throw new Error('real hosted services absent');
        await services.prove(admin, databaseUrl);
        asPlatform(`begin; set local role ops_astro_live_receiver;
        select current_user; select count(*) from realtime.messages; rollback;`);
        expect(
          await admin.execute(`select r.rolname from pg_auth_members m join pg_roles r on r.oid=m.member
        where m.roleid='ops_astro_live_receiver'::regrole and r.rolname in ('supabase_admin','supabase_realtime_admin')`),
        ).toEqual([]);
      });
    },
    240_000,
  );
});

describe('hosted migrations from nothing', () => {
  it('applies every migration from nothing before the Storage update', async () => {
    await hosted('fresh', async (admin) => {
      expect((await applyMigrations(admin, migrations)).applied).toEqual(
        migrations.map(({ version }) => version),
      );
    });
  }, 240_000);
  it('begins once a readiness probe still connected has left (#4167)', async () => {
    await hosted('probed', async (admin) => {
      expect((await applyMigrations(admin, migrations.slice(0, 1))).applied).toHaveLength(1);
    });
  }, 240_000);
});

async function hosted(
  mode: 'stock' | 'planted' | 'old' | 'fresh' | 'probed',
  run: (
    admin: AdminConnection,
    asPlatform: (sql: string, refused?: string) => void,
    services?: HostedServices,
    databaseUrl?: string,
  ) => Promise<void>,
): Promise<void> {
  const leaks = leakRun();
  const name = `ops-hosted-migrations-${leaks.id}`;
  const password = randomBytes(24).toString('hex');
  const docker = (args: string[], input?: string, env: NodeJS.ProcessEnv = {}) =>
    spawnSync('docker', args, {
      encoding: 'utf8',
      timeout: 120_000,
      input,
      env: { ...process.env, POSTGRES_PASSWORD: password, ...env },
    });
  const asPlatform = (sql: string, refused?: string): void =>
    platformSql(docker, name, sql, refused);
  let admin: AdminConnection | undefined;
  let held: Awaited<ReturnType<typeof holdProbe>> | undefined;
  try {
    await start(docker, name, leaks.tag('/var/lib/postgresql/data'));
    let services: HostedServices | undefined;
    const bare = mode === 'old' || mode === 'probed';
    if (bare) asPlatform(PLATFORM);
    else services = await bootstrapRealtime(docker, name, password, leaks.label, asPlatform);
    if (mode === 'planted') asPlatform(PLANTED);
    if (!bare) asPlatform(STORAGE);
    const port = /^127\.0\.0\.1:(\d+)\s*$/u.exec(docker(['port', name, '5432/tcp']).stdout)?.[1];
    if (port === undefined) throw new Error('hosted migration test has no loopback port');
    const databaseUrl = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    admin = connectAsAdmin(databaseUrl, {
      source: 'harness',
    });
    await admin.execute('create role ops_astro_app nologin');
    if (mode === 'probed') held = await holdProbe(databaseUrl);
    await probesGone(admin);
    await run(admin, asPlatform, services, databaseUrl);
  } finally {
    await held?.left;
    await admin?.close();
    cleanup(docker, name, leaks);
  }
}

async function ready(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    if (check()) return;
    // oxlint-disable-next-line no-await-in-loop -- wait for this owned container
    await pause(1_000);
  }
  throw new Error('hosted migration test database never became ready');
}

function platformSql(
  docker: (args: string[], input?: string) => { status: number | null; stderr: string },
  name: string,
  sql: string,
  refused?: string,
): void {
  const result = docker(
    [
      'exec',
      '-i',
      name,
      'psql',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
    ],
    sql,
  );
  if (refused === undefined) expect(result.status, result.stderr).toBe(0);
  else {
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(refused);
  }
}

async function start(docker: Docker, name: string, tags: string[]): Promise<void> {
  expect(
    docker([
      'run',
      '--detach',
      // The image's own check would connect every two seconds, and a migration refuses beside it (#4167).
      '--no-healthcheck',
      '--name',
      name,
      '--env',
      'POSTGRES_PASSWORD',
      '--publish',
      '127.0.0.1::5432',
      '--publish',
      '127.0.0.1::4000',
      '--publish',
      '127.0.0.1::3000',
      ...tags,
      IMAGE,
    ]).status,
  ).toBe(0);
  await ready(
    () =>
      docker(['exec', name, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres']).status === 0,
  );
  const health = docker(['inspect', '--format', '{{json .State.Health}}', name]).stdout.trim();
  expect(health, 'the image probes the database by itself').toBe('null');
}

function refusesReachableReceiver(asPlatform: (sql: string, refused?: string) => void): void {
  for (const [plant, refusal] of cataloguePlants) {
    asPlatform(`begin; ${plant}; ${RECEIVER_CHECK}; rollback;`, refusal);
  }
  for (const plant of routinePlants) {
    asPlatform(`begin; ${plant}; ${RECEIVER_CHECK}; rollback;`, 'outside its receive-only profile');
  }
  for (const plant of plants) {
    asPlatform(
      `begin; ${plant}; ${RECEIVER_CHECK}; rollback;`,
      'Live receiver reachability check failed',
    );
  }
}

async function proveUpgrade(
  admin: AdminConnection,
  asPlatform: (sql: string) => void,
): Promise<void> {
  expect(
    await admin.execute(`select current_user, rolsuper from pg_roles where rolname=current_user`),
  ).toEqual([{ current_user: 'postgres', rolsuper: false }]);
  // Keep supautils' reserved-role protection active: even an unrelated
  // membership grant to its platform superuser must be refused.
  await expect(admin.execute('grant ops_astro_app to supabase_admin')).rejects.toMatchObject({
    code: '42501',
  });
  await applyMigrations(
    admin,
    migrations.filter(({ version }) => version <= DEPLOYED),
  );
  const pending = migrations
    .filter(({ version }) => version > DEPLOYED)
    .map(({ version }) => version);
  expect(pending).toContain('20261221045329_live_receiver_role');
  const before = pending.filter((version) => version < FIRST_STORAGE_ROUTINES_CHECK);
  expect(await proveStorageUpdate(admin, asPlatform, migrations)).toEqual(before);
  expect((await applyMigrations(admin, migrations)).applied).toEqual(pending.slice(before.length));
  expect((await applyMigrations(admin, migrations)).applied).toEqual([]);
  const platformFunctions = JSON.parse(
    readFileSync(new URL('../support/hosted-realtime-functions.json', import.meta.url), 'utf8'),
  ) as string[];
  const storageFunctions = JSON.parse(
    readFileSync(new URL('../support/hosted-storage-functions.json', import.meta.url), 'utf8'),
  ) as string[];
  expect(
    await admin.execute(`select format('%s.%s(%s)',n.nspname,p.proname,
          replace(oidvectortypes(p.proargtypes),', ',',')) as signature
          from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname in ('public','ops','storage','realtime')
          and has_function_privilege('ops_astro_live_receiver',p.oid,'EXECUTE')
          order by 1`),
  ).toEqual(
    [...platformFunctions, ...storageFunctions, 'public.ops_live_may_receive(text)']
      .toSorted()
      .map((signature) => ({ signature })),
  );
  await proveStorageOutOfReach(admin);
}

// MIGFAIL1055: PUBLIC may run Storage's routines, but the receiver has no USAGE
// on storage, so it cannot reach one: the migrations' pins hold only while that stays so.
async function proveStorageOutOfReach(admin: AdminConnection): Promise<void> {
  expect(
    await admin.execute(
      `select has_schema_privilege('ops_astro_live_receiver','storage','USAGE') as usage`,
    ),
  ).toEqual([{ usage: false }]);
  await expect(
    admin.transaction(async (execute) => {
      await execute('set local role ops_astro_live_receiver');
      await execute(`select storage.foldername('a/b')`);
    }),
  ).rejects.toMatchObject({ code: '42501' });
}

function cleanup(docker: Docker, name: string, leaks: ReturnType<typeof leakRun>): void {
  docker(['rm', '--force', `${name}-rest`, `${name}-realtime`]);
  docker(['rm', '--force', '--volumes', name]);
  for (const resource of leaks.leftBehind()) {
    if (resource.startsWith('volume ')) docker(['volume', 'rm', resource.slice(7)]);
  }
  expect(leaks.leftBehind()).toEqual([]);
}
