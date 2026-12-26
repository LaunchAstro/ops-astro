// SPDX-License-Identifier: AGPL-3.0-only
//
// The staff tool, before it connects (scripts/ops/add-staff.ts): production's
// project alone, as the bootstrap. It refuses either database address on
// staging's project or on any other, one that does not require TLS, a sign-in
// address on another project, a missing service key, and malformed arguments,
// naming the setting and never its value.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { staffInput } from '../../scripts/ops/add-staff.ts';
import { Refusal } from '../../scripts/ops/staging-reset.ts';
import { adminAddress, projectRef } from './production-bootstrap.fixture.ts';

const COMMAND = new URL('../../scripts/ops/add-staff.mjs', import.meta.url).pathname;
const PRODUCTION = projectRef();
const STAGING = projectRef();
const runtimeAddress = (project: string, query = '?sslmode=require'): string =>
  adminAddress(project, query).replace('postgres.', 'ops_astro_api.');

const SETTINGS: Record<string, string | undefined> = {
  PRODUCTION_PROJECT_REF: PRODUCTION,
  STAGING_PROJECT_REF: STAGING,
  DATABASE_ADMIN_URL: adminAddress(PRODUCTION),
  DATABASE_URL: runtimeAddress(PRODUCTION),
  GOTRUE_URL: `https://${PRODUCTION}.supabase.co/auth/v1`,
  SUPABASE_SERVICE_KEY: 'service-key-stand-in',
};

const GRANTER = randomUUID();
const admit = (extra: string[] = []): string[] => [
  'admit',
  '--business-key',
  'agencyastro',
  '--name',
  'Len Example',
  '--email',
  'len@example.test',
  '--granted-by-person',
  GRANTER,
  ...extra,
];

function refusalOf(settings: Record<string, string | undefined>, args: string[]): string {
  try {
    staffInput(settings, args);
    return '';
  } catch (error) {
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}

it('takes an admission and a correction on production’s project', () => {
  expect(staffInput(SETTINGS, admit(['--dry-run']))).toStrictEqual({
    act: 'admit',
    businessKey: 'agencyastro',
    address: 'len@example.test',
    name: 'Len Example',
    grantedBy: GRANTER,
    dryRun: true,
  });
  const subject = randomUUID();
  expect(
    staffInput(SETTINGS, [
      'reconcile',
      '--business-key',
      'agencyastro',
      '--email',
      'len@example.test',
      '--subject',
      subject,
      '--granted-by-person',
      GRANTER,
    ]),
  ).toStrictEqual({
    act: 'reconcile',
    businessKey: 'agencyastro',
    address: 'len@example.test',
    subject,
    grantedBy: GRANTER,
    dryRun: false,
  });
});

it('refuses either database address on staging’s project or any project but production’s', () => {
  expect(refusalOf({ ...SETTINGS, DATABASE_ADMIN_URL: adminAddress(STAGING) }, admit())).toBe(
    "DATABASE_ADMIN_URL reaches staging's project",
  );
  expect(refusalOf({ ...SETTINGS, DATABASE_URL: runtimeAddress(STAGING) }, admit())).toBe(
    "DATABASE_URL reaches staging's project",
  );
  expect(refusalOf({ ...SETTINGS, DATABASE_URL: runtimeAddress(projectRef()) }, admit())).toBe(
    "DATABASE_URL is not production's project",
  );
  expect(refusalOf({ ...SETTINGS, STAGING_PROJECT_REF: undefined }, admit())).toBe(
    'STAGING_PROJECT_REF is not set',
  );
});

it('refuses a database address that does not require TLS', () => {
  expect(
    refusalOf({ ...SETTINGS, DATABASE_ADMIN_URL: adminAddress(PRODUCTION, '') }, admit()),
  ).toMatch(/^DATABASE_ADMIN_URL does not require TLS/u);
  expect(
    refusalOf(
      { ...SETTINGS, DATABASE_URL: runtimeAddress(PRODUCTION, '?sslmode=prefer') },
      admit(),
    ),
  ).toMatch(/^DATABASE_URL does not require TLS/u);
});

it('refuses a sign-in address on another project or on loopback, and no service key', () => {
  const other = `https://${STAGING}.supabase.co/auth/v1`;
  expect(refusalOf({ ...SETTINGS, GOTRUE_URL: other }, admit())).toBe(
    "GOTRUE_URL is not production's project",
  );
  // A loopback stand-in serves a test that set the test-only mark, and nothing else.
  expect(refusalOf({ ...SETTINGS, GOTRUE_URL: 'http://127.0.0.1:9999/auth/v1' }, admit())).toBe(
    "GOTRUE_URL is not production's project",
  );
  expect(refusalOf({ ...SETTINGS, SUPABASE_SERVICE_KEY: '' }, admit())).toBe(
    'SUPABASE_SERVICE_KEY is not set',
  );
});

it('refuses malformed arguments before reading any setting', () => {
  expect(refusalOf(SETTINGS, admit().slice(1))).toMatch(/^name the act/u);
  expect(refusalOf(SETTINGS, [...admit(), '--seed'])).toMatch(/^name the act/u);
  expect(refusalOf({}, admit().with(6, 'len'))).toBe('--email is not an address');
  expect(refusalOf({}, admit().with(8, 'Nathan'))).toBe('--granted-by-person is not a person id');
  expect(refusalOf(SETTINGS, admit().with(4, ' '))).toBe('--name is not a name');
  expect(refusalOf(SETTINGS, admit(['--subject', randomUUID()]))).toMatch(/^admit makes its own/u);
  const reconcile = ['reconcile', ...admit().slice(1, 3), ...admit().slice(5)];
  expect(refusalOf(SETTINGS, reconcile)).toBe('--subject is not a sign-in id');
});

it('the command refuses staging’s project and prints no value', () => {
  const result = spawnSync(process.execPath, [COMMAND, ...admit()], {
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'] ?? '',
      ...SETTINGS,
      DATABASE_ADMIN_URL: adminAddress(STAGING),
      STAFF_PASSWORD: 'a-password-from-custody-stand-in',
    },
  });
  const printed = `${result.stdout}${result.stderr}`;
  expect(result.status).toBe(1);
  expect(printed).toContain("add-staff: refused: DATABASE_ADMIN_URL reaches staging's project");
  for (const value of [STAGING, PRODUCTION, 'a-password-from-custody', 'service-key-stand-in'])
    expect(printed).not.toContain(value);
});
