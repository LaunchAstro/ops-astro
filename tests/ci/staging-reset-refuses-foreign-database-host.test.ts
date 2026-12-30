// SPDX-License-Identifier: AGPL-3.0-only
// A database host that is not Supabase's belongs to no project.

import { expect, it } from 'vitest';
import { databaseProject } from '../../scripts/ops/staging-reset.ts';

it('a database host outside Supabase is refused even when its login claims the staging project', () => {
  const staging = 'abcdefghijklmnopqrst';
  const address = `postgres://migration.${staging}:example@production-db.example.test/postgres`;

  expect(() => databaseProject('DATABASE_ADMIN_URL', address)).toThrow(
    /^DATABASE_ADMIN_URL is not a Supabase database host$/u,
  );
});
