// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import * as records from '../../packages/core-records/src/index.ts';
import * as delegation from '../../packages/core-records/src/authority/delegations.ts';
import * as surface from '../../packages/core-records/src/authority/delegation-surface.ts';
import * as identity from '../../packages/core-records/src/identity/index.ts';

it('the records digest keeps its delegation origin when identity exports another digest', () => {
  expect(records.digestOf).toBe(delegation.digestOf);
  expect(records.digestOf).not.toBe(identity.digestOf);
});

it('the records entry point retains the purpose delegation lock from main', () => {
  expect(records.lockPurposeDelegation).toBe(delegation.lockPurposeDelegation);
});

it('the records entry point preserves every reviewed delegation surface binding', () => {
  for (const [name, value] of Object.entries(surface)) {
    expect(Reflect.get(records, name), name).toBe(value);
  }
});
