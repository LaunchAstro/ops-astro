// SPDX-License-Identifier: AGPL-3.0-only
//
// The driver decodes a `user` named in an address's query and sends it as the
// login, over the one written before the host, and the pooler picks the project
// by that login. So the check on an address refuses the encoded spelling too.

import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseProject } from '../../scripts/ops/staging-reset.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { TEST_ONLY_MARKER } from '../support/marker.ts';

const serverUrl = databaseUrlFromEnvironment();
const STAGING = 'abcdefghijklmnopqrst';
const PRODUCTION = 'zyxwvutsrqponmlkjihg';

it.skipIf(serverUrl === undefined)(
  'an encoded startup user cannot pass one project off as another',
  async () => {
    const role = `encoded_user_${randomBytes(6).toString('hex')}.${PRODUCTION}`;
    const password = `${TEST_ONLY_MARKER}-${randomBytes(18).toString('hex')}`;
    const server = connectAsAdmin(serverUrl ?? '', { source: 'harness' });
    try {
      await server.execute(`create role "${role}" login password '${password}'`);
      const address = new URL(serverUrl ?? '');
      address.search = '';
      address.username = `owner.${STAGING}`;
      address.password = password;
      const named = `?%75ser=${encodeURIComponent(role)}`;

      const database = connectAsAdmin(`${address.toString()}${named}`, { source: 'harness' });
      try {
        const [row] = await database.execute<{ actual: string }>('select current_user as actual');
        expect(row?.actual, 'the driver sends the decoded query user as the login').toBe(role);
      } finally {
        await database.close();
      }

      // The same address at the public pooler's name, which the check judges.
      address.hostname = 'aws-0-ap-southeast-2.pooler.supabase.com';
      const judged = address.toString();
      expect(databaseProject('DATABASE_ADMIN_URL', judged), 'without the query').toBe(STAGING);
      expect(() => databaseProject('DATABASE_ADMIN_URL', `${judged}${named}`)).toThrow(
        /^DATABASE_ADMIN_URL names its host twice$/u,
      );
    } finally {
      await server.execute(`drop role if exists "${role}"`);
      await server.close();
    }
  },
  60_000,
);
