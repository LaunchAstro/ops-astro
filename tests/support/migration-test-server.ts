// SPDX-License-Identifier: AGPL-3.0-only
// A database name does not isolate COMMENT ON ROLE or other shared catalogues.
// Grouped migration suites need Docker and the pinned local Postgres image.
import { expect, inject } from 'vitest';
import { databaseUrlFromEnvironment } from './fresh-database.ts';
import type { MigrationServers } from './migration-test-server-setup.ts';

export function migrationTestServer(): string | undefined {
  const configured = databaseUrlFromEnvironment();
  if (configured === undefined || process.env['SUITE_PART'] !== undefined) return configured;
  const servers: MigrationServers = inject('migrationTestServers');
  const file = expect.getState().testPath;
  const url = file === undefined ? undefined : servers[file];
  if (url === undefined)
    throw new Error('private migration server was not provided for this suite');
  return url;
}
