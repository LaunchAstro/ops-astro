// SPDX-License-Identifier: AGPL-3.0-only
//
// The site runner's own database login (#1966), as the runbook makes it: a
// member of `ops_astro_site_runner` alone, serving the businesses it is given.
// The site suites run the runner's database calls on it, so a statement that
// needs a right the role does not hold fails there.

import { randomBytes } from 'node:crypto';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import type { FreshDatabase } from '../support/fresh-database.ts';

export interface RunnerLogin {
  readonly db: Database;
  readonly url: string;
  readonly role: string;
  /** The login's connections closed and the login gone; before the database is dropped. */
  readonly drop: () => Promise<void>;
}

export async function runnerLogin(
  fresh: Pick<FreshDatabase, 'admin' | 'appUrl' | 'name'>,
  businesses: readonly string[],
): Promise<RunnerLogin> {
  const role = `${fresh.name}_runner`;
  const password = randomBytes(24).toString('base64url');
  await fresh.admin.execute(
    `create role "${role}" login password '${password}' nosuperuser nocreatedb nocreaterole ` +
      `nobypassrls inherit connection limit 6 in role ops_astro_site_runner`,
  );
  await fresh.admin.execute(`grant connect on database "${fresh.name}" to "${role}"`);
  for (const business of businesses) {
    // oxlint-disable-next-line no-await-in-loop -- one business at a time
    await fresh.admin.execute('insert into ops.site_runner_businesses (business_id) values ($1)', [
      business,
    ]);
  }
  const address = new URL(fresh.appUrl);
  address.username = role;
  address.password = password;
  const url = address.toString();
  const db = connect(url, { source: 'runtime', max: 2 });
  return {
    db,
    url,
    role,
    drop: async () => {
      await db.close();
      await fresh.admin.execute(`drop owned by "${role}"`);
      await fresh.admin.execute(`drop role "${role}"`);
    },
  };
}
