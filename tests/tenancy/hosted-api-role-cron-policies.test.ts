// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: the outside-public policy guard admits only the exact platform-owned pg_cron policy catalogue shape and refuses widened conditions, role or command changes, missing extension membership, replaced ownership and disabled row security
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { RECEIVER_CHECK as CHECK } from '../support/storage-routines-check.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const REFUSAL = 'API-role catalogue check failed:';

// Plain Postgres has no pg_cron library. This transaction-only catalogue fixture
// uses a real extension dependency, with pg_cron's name and platform ownership.
// A separate pinned Supabase-image proof exercises the actual installed extension.
const CRON = `
  create role supabase_admin superuser nologin;
  create schema cron authorization supabase_admin;
  create extension hstore schema pg_catalog;
  update pg_extension set extname = 'pg_cron', extowner = 'supabase_admin'::regrole
    where extname = 'hstore';
  alter extension pg_cron add schema cron;
  create table cron.job (username text);
  create table cron.job_run_details (username text);
  alter table cron.job owner to supabase_admin;
  alter table cron.job_run_details owner to supabase_admin;
  alter extension pg_cron add table cron.job;
  alter extension pg_cron add table cron.job_run_details;
  grant select on cron.job to public;
  grant select, delete on cron.job_run_details to public;
  alter table cron.job enable row level security;
  alter table cron.job_run_details enable row level security;
  create policy cron_job_policy on cron.job using (username = current_user);
  create policy cron_job_run_details_policy on cron.job_run_details using (username = current_user);
`;

const REFUSED_CHANGES = [
  ['a widened condition', 'alter policy cron_job_policy on cron.job using (true)'],
  ['a changed WITH CHECK', 'alter policy cron_job_policy on cron.job with check (true)'],
  ['a different role', 'alter policy cron_job_policy on cron.job to authenticated'],
  ['an extra role', 'alter policy cron_job_policy on cron.job to anon, authenticated'],
  ['a different name', 'alter policy cron_job_policy on cron.job rename to another_policy'],
  [
    'a different command',
    `drop policy cron_job_policy on cron.job;
     create policy cron_job_policy on cron.job for select using (username = current_user)`,
  ],
  ['disabled row security', 'alter table cron.job disable row level security'],
  [
    'disabled row security after the policy was removed',
    'drop policy cron_job_policy on cron.job; alter table cron.job disable row level security',
  ],
  [
    'a username column with a different type',
    `drop policy cron_job_policy on cron.job;
     alter table cron.job alter column username type name;
     create policy cron_job_policy on cron.job using (username = current_user)`,
  ],
  ['a non-extension table', 'alter extension pg_cron drop table cron.job'],
  ['a non-extension schema', 'alter extension pg_cron drop schema cron'],
  ['another extension', "update pg_extension set extname = 'other_cron' where extname = 'pg_cron'"],
  ['another relation name', 'alter table cron.job rename to copied_job'],
  ['another schema name', 'alter schema cron rename to copied_cron'],
  ['a repository-owned table', 'alter table cron.job owner to current_user'],
  ['a repository-owned schema', 'alter schema cron owner to current_user'],
  [
    'a repository-owned extension',
    "update pg_extension set extowner = current_user::regrole where extname = 'pg_cron'",
  ],
  ['a platform-named role without platform authority', 'alter role supabase_admin nosuperuser'],
  [
    'an additional permissive policy',
    'create policy another_policy on cron.job_run_details using (true)',
  ],
  [
    'a widened run-details condition',
    'alter policy cron_job_run_details_policy on cron.job_run_details using (true)',
  ],
] as const;

describe.skipIf(databaseUrlFromEnvironment() === undefined)('API-role cron policy pins', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_cron');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  async function run(plant: string) {
    await db.admin.transaction(async (execute) => {
      await execute(CRON);
      await execute(plant);
      await execute(`set local session authorization ${db.restrictedRole}`);
      await execute(CHECK);
      throw new Error('the check passed');
    });
  }

  it('admits both exact extension policies under a non-platform migration role', async () => {
    await expect(run('select 1')).rejects.toThrow(/^the check passed$/u);
  });

  it.each(['job', 'job_run_details'])('admits the exact policy on cron.%s alone', async (table) => {
    const other = table === 'job' ? 'job_run_details' : 'job';
    await expect(
      run(`alter extension pg_cron drop table cron.${other}; drop table cron.${other}`),
    ).rejects.toThrow(/^the check passed$/u);
  });

  it.each(REFUSED_CHANGES)('refuses %s', async (_, plant) => {
    await expect(run(plant)).rejects.toThrow(REFUSAL);
  });

  it('refuses the pin when the migration role can become the platform owner', async () => {
    await expect(run(`grant supabase_admin to ${db.restrictedRole}`)).rejects.toThrow(REFUSAL);
  });
});
