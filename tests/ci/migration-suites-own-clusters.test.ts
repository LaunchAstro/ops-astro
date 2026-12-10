// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const suites = [
  'tests/support/migrated-template.test.ts',
  'tests/runtime/storage-backstop-migrations.test.ts',
  'tests/runtime/upgrade-guards.test.ts',
  'tests/tenancy/migration-prefixes.test.ts',
  'tests/tenancy/migration-runner-guard.test.ts',
];

it.each(suites)('%s obtains its server from the private migration fixture', (file) => {
  const source = readFileSync(file, 'utf8');
  expect(
    /import \{ migrationTestServer \} from '[^']+migration-test-server\.ts';/u.test(source),
    'imports the migration fixture',
  ).toBe(true);
  expect(
    /const serverUrl = await migrationTestServer\(\);/u.test(source),
    'acquires the suite server during collection',
  ).toBe(true);
});
