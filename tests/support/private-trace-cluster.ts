// SPDX-License-Identifier: AGPL-3.0-only
// Trace export waits for the cluster's oldest transaction, even when it is
// in another database. Give timing-sensitive trace schedules their own server.
import { afterAll, beforeAll } from 'vitest';
import { databaseUrlFromEnvironment } from './fresh-database.ts';
import { privatePostgres, type PrivatePostgres } from './private-postgres.ts';

export function usePrivateTraceCluster(): void {
  const server = databaseUrlFromEnvironment();
  const app = process.env['DATABASE_URL'];
  const admin = process.env['DATABASE_ADMIN_URL'];
  let cluster: PrivatePostgres | undefined;
  beforeAll(async () => {
    if (server === undefined) return;
    cluster = await privatePostgres(server);
    process.env['DATABASE_URL'] = cluster.url;
    process.env['DATABASE_ADMIN_URL'] = cluster.url;
  }, 180_000);
  // Register before the world's teardown: stacked afterAll hooks drop its
  // databases and close its connections before this server is removed.
  afterAll(() => {
    try {
      cluster?.close();
    } finally {
      if (app === undefined) delete process.env['DATABASE_URL'];
      else process.env['DATABASE_URL'] = app;
      if (admin === undefined) delete process.env['DATABASE_ADMIN_URL'];
      else process.env['DATABASE_ADMIN_URL'] = admin;
    }
  });
}
