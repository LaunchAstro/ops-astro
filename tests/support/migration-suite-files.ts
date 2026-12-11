// SPDX-License-Identifier: AGPL-3.0-only
export const MIGRATION_SUITES = [
  'tests/support/migrated-template.test.ts',
  'tests/runtime/storage-backstop-migrations.test.ts',
  'tests/runtime/upgrade-guards.test.ts',
  'tests/tenancy/migration-prefixes.test.ts',
  'tests/tenancy/migration-runner-guard.test.ts',
] as const;
