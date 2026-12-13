// SPDX-License-Identifier: AGPL-3.0-only
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readProviderSuites } from '../../scripts/provider-suites.ts';

it('retains both provider suites in the pinned GoTrue runner shared inventory', () => {
  const covered = readProviderSuites(join(import.meta.dirname, '../..'));
  expect(covered).toEqual(
    expect.arrayContaining([
      'tests/access/login-provision-provider.test.ts',
      'tests/access/address-release-provider.test.ts',
    ]),
  );
});
