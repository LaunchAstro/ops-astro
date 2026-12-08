// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-1 staging logins (STAGING-PREP B3), #1999 PR 1's proof 17 (#2717): the
// sign-in lookup's own login is made after the reset in exactly its one group,
// and one already there holding more is refused. Beside
// s0-1-staging-logins.test.ts, which judges every other login the same way.

import { describe, expect, it } from 'vitest';
import { LOGINS, loginsBeyondTheirGroup, statementsFor } from '../../scripts/ops/staging-logins.ts';

const existing = (overrides: Record<string, unknown> = {}) => ({
  rolname: 'ops_astro_lookup_login',
  powers: false,
  admin: false,
  groups: ['ops_astro_lookup'],
  ...overrides,
});

describe('S0-1 staging logins: a login already there with more than its one group is refused', () => {
  it('17. the sign-in login is made in exactly its one group, and one holding more is refused', () => {
    const own = { rolname: 'ops_astro_sign_in_login', groups: ['ops_astro_sign_in'] };
    expect(loginsBeyondTheirGroup([existing(own)])).toBeUndefined();
    for (const groups of [['ops_astro_lookup', 'ops_astro_sign_in'], ['ops_astro_lookup'], []]) {
      expect(loginsBeyondTheirGroup([existing({ ...own, groups })])).toBe(
        'ops_astro_sign_in_login already holds more than its one group: drop it by hand, then run this again',
      );
    }
    const statements = statementsFor('after-reset', [
      {
        login: LOGINS.find((login) => login.role === 'ops_astro_sign_in_login')!,
        password: 'pw',
        address: '',
      },
    ]);
    expect(statements).toContain(
      'grant ops_astro_sign_in to ops_astro_sign_in_login with inherit false',
    );
  });
});
