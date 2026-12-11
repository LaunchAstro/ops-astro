// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';
import { PROTECTED_TASK_FIELDS } from '../../packages/core-records/src/tasks/spine.ts';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/surface.ts';
import { TARGET_FREE } from '../acceptance/cd-target-free.ts';
import {
  assertOperationInventory,
  PINNED_IDENTIFIER_OPERATIONS,
} from '../acceptance/operation-inventory.ts';

// Check the repository contracts without waiting for database conformance.
it('the task spine names twenty-seven protected fields', () => {
  expect(PROTECTED_TASK_FIELDS).toHaveLength(27);
});

it('the carriage upgrade contains four migrations in its reserved interval', () => {
  const carriage = readMigrations('migrations').filter(
    (migration) => migration.version >= '20261013010000' && migration.version < '20261013010400',
  );
  expect(carriage).toHaveLength(4);
});

it('the exported catalogue and target-free fixtures match the independent operation inventory', () => {
  assertOperationInventory(
    COMMAND_SURFACE.map((entry) => entry.name),
    TARGET_FREE.map(([name]) => name),
  );
});

it('the timing matrix covers the recorded identifier-bearing operations', () => {
  const targetFree = new Set(TARGET_FREE.map(([name]) => name));
  expect(
    COMMAND_SURFACE.filter((entry) => !targetFree.has(entry.name))
      .map((entry) => entry.name)
      .toSorted(),
  ).toStrictEqual(PINNED_IDENTIFIER_OPERATIONS);
});
