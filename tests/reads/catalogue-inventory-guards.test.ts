// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { COMMAND_SURFACE } from '../../packages/core-wire/src/surface.ts';
import { TARGET_FREE } from '../acceptance/cd-target-free.ts';
import { assertOperationInventory } from '../acceptance/operation-inventory.ts';

const operations = COMMAND_SURFACE.map((entry) => entry.name);
const targetFree = TARGET_FREE.map(([name]) => name);
const identifier = operations.find((name) => !targetFree.includes(name));
const otherIdentifier = operations.find(
  (name) => name !== identifier && !targetFree.includes(name),
);
const free = targetFree[0];
if (identifier === undefined || otherIdentifier === undefined || free === undefined)
  throw new Error('inventory fixtures are empty');

it('accepts the recorded surface and target-free fixtures in either order', () => {
  expect(() => assertOperationInventory(operations, targetFree)).not.toThrow();
  expect(() =>
    assertOperationInventory(operations.toReversed(), targetFree.toReversed()),
  ).not.toThrow();
});

it.each([
  ['an unlisted operation', [...operations, 'unlisted.operation'], targetFree],
  ['a missing operation', operations.filter((name) => name !== identifier), targetFree],
  [
    'a renamed operation without changing the total',
    operations.map((name) => (name === identifier ? 'unlisted.operation' : name)),
    targetFree,
  ],
  [
    'a duplicate operation replacing another at the same total',
    operations.map((name) => (name === identifier ? otherIdentifier : name)),
    targetFree,
  ],
  ['an unlisted target-free name', operations, [...targetFree, 'unlisted.operation']],
  ['a duplicate target-free name', operations, [...targetFree, free]],
  [
    'exchanged identifier classifications without changing either total',
    operations,
    targetFree.map((name) => (name === free ? identifier : name)),
  ],
] as const)('refuses %s', (_, names, freeNames) => {
  expect(() => assertOperationInventory(names, freeNames)).toThrow();
});
