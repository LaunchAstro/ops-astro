// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-1 staging logins (STAGING-PREP B3). Hosted staging has no container that
// makes the product's logins, so a person makes them with one command, run
// twice: before the reset, the app group the migrations grant to and the
// runtime login in it; after the reset, one login for each group the
// migrations made (the lookup, the backup identity, the outbox forwarder).
// These are the decisions, judged before anything connects.

import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  LOGINS,
  loginsBeyondTheirGroup,
  loginAddresses,
  loginsRefusal,
  scramVerifier,
  statementsFor,
} from '../../scripts/ops/staging-logins.ts';

const STAGING = 'abcdefghijabcdefghij';
const PRODUCTION = 'zyxwvutsrqzyxwvutsrq';
const POOLER = 'aws-0-ap-southeast-2.pooler.supabase.com';
const admin = (ref: string, host = POOLER): string =>
  `postgresql://postgres.${ref}:secret-admin@${host}:5432/postgres?sslmode=require`;

const environment = (overrides: Record<string, string | undefined> = {}) => ({
  STAGING_PROJECT_REF: STAGING,
  PRODUCTION_PROJECT_REF: PRODUCTION,
  DATABASE_ADMIN_URL: admin(STAGING),
  OPS_LOGINS_DIR: '/tmp/not-made-yet',
  ...overrides,
});

describe('S0-1 staging logins: refused before connecting, by setting name', () => {
  it('takes exactly one step, before-reset or after-reset', () => {
    expect(loginsRefusal(environment(), [])).toBe('name one step: before-reset or after-reset');
    expect(loginsRefusal(environment(), ['now'])).toBe(
      'name one step: before-reset or after-reset',
    );
    expect(loginsRefusal(environment(), ['before-reset', 'after-reset'])).toBe(
      'name one step: before-reset or after-reset',
    );
    expect(loginsRefusal(environment(), ['before-reset'])).toBeUndefined();
    expect(loginsRefusal(environment(), ['after-reset'])).toBeUndefined();
  });

  it("refuses an admin address of another project or of production's", () => {
    expect(
      loginsRefusal(environment({ DATABASE_ADMIN_URL: admin('qqqqqqqqqqqqqqqqqqqq') }), [
        'before-reset',
      ]),
    ).toBe("DATABASE_ADMIN_URL is not staging's project");
    expect(
      loginsRefusal(environment({ DATABASE_ADMIN_URL: admin(PRODUCTION) }), ['before-reset']),
    ).toBe("DATABASE_ADMIN_URL reaches production's project");
    expect(loginsRefusal(environment({ STAGING_PROJECT_REF: PRODUCTION }), ['before-reset'])).toBe(
      "STAGING_PROJECT_REF is production's",
    );
  });

  it('refuses any host but the Sydney pooler, whatever the login says', () => {
    expect(
      loginsRefusal(environment({ DATABASE_ADMIN_URL: admin(STAGING, 'db.example.test') }), [
        'before-reset',
      ]),
    ).toBe('DATABASE_ADMIN_URL is not a Supabase database host');
    // The direct host is staging's, but the logins' addresses go through the pooler.
    expect(
      loginsRefusal(
        environment({ DATABASE_ADMIN_URL: admin(STAGING, `db.${STAGING}.supabase.co`) }),
        ['before-reset'],
      ),
    ).toBe("DATABASE_ADMIN_URL is not Supabase's pooler in Sydney");
  });
});

describe('S0-1 staging logins: every setting needed, no value named', () => {
  it('refuses an admin address that does not require TLS: the verifiers cross it', () => {
    const bare = admin(STAGING).replace('?sslmode=require', '');
    for (const query of [
      '',
      '?sslmode=disable',
      '?sslmode=allow',
      '?sslmode=prefer',
      '?ssl=false',
    ]) {
      expect(
        loginsRefusal(environment({ DATABASE_ADMIN_URL: `${bare}${query}` }), ['before-reset']),
      ).toBe('DATABASE_ADMIN_URL does not require TLS (add ?sslmode=require or stricter)');
    }
    for (const mode of ['require', 'verify-ca', 'verify-full']) {
      expect(
        loginsRefusal(environment({ DATABASE_ADMIN_URL: `${bare}?sslmode=${mode}` }), [
          'before-reset',
        ]),
      ).toBeUndefined();
    }
  });

  it('needs every setting, and a folder for the new addresses', () => {
    for (const name of ['STAGING_PROJECT_REF', 'DATABASE_ADMIN_URL', 'OPS_LOGINS_DIR']) {
      expect(loginsRefusal(environment({ [name]: undefined }), ['before-reset'])).toBe(
        `${name} is not set`,
      );
    }
  });

  it('names no value in a refusal', () => {
    const refusal =
      loginsRefusal(environment({ DATABASE_ADMIN_URL: admin(PRODUCTION) }), ['before-reset']) ?? '';
    for (const value of [PRODUCTION, STAGING, 'secret-admin', POOLER]) {
      expect(refusal).not.toContain(value);
    }
  });
});

describe('S0-1 staging logins: each login, its one group and its address', () => {
  it('before the reset: the app group and the runtime login in it, inheriting', () => {
    const before = LOGINS.filter((login) => login.step === 'before-reset');
    expect(before.map((login) => [login.setting, login.role, login.group, login.inherit])).toEqual([
      ['DATABASE_URL', 'ops_astro_api', 'ops_astro_app', true],
    ]);
  });

  it('after the reset: lookup, sign-in, backup identity, forwarder, upkeep and trace export, each only by setting its role', () => {
    const after = LOGINS.filter((login) => login.step === 'after-reset');
    expect(after.map((login) => [login.setting, login.role, login.group, login.inherit])).toEqual([
      ['DATABASE_LOOKUP_URL', 'ops_astro_lookup_login', 'ops_astro_lookup', false],
      // #1999 PR 1 (#2717): the sign-in lookup's own login, one group (20261208230000).
      ['DATABASE_SIGN_IN_URL', 'ops_astro_sign_in_login', 'ops_astro_sign_in', false],
      ['BACKUP_SOURCE_URL', 'ops_astro_backup_login', 'ops_astro_backup', false],
      ['DATABASE_FORWARDER_URL', 'ops_astro_forwarder_login', 'ops_astro_forwarder', false],
      ['DATABASE_UPKEEP_URL', 'ops_astro_upkeep_login', 'ops_astro_upkeep', false],
      ['DATABASE_TRACE_URL', 'ops_astro_trace_login', 'ops_astro_trace', false],
    ]);
  });

  it("gives each address the pooler's <login>.<reference> form over TLS, Vercel's on the transaction port", () => {
    const addresses = loginAddresses(admin(STAGING), STAGING, 'after-reset', () => 'pw-1');
    expect(addresses.map(({ login, address }) => [login.setting, address])).toEqual([
      [
        'DATABASE_LOOKUP_URL',
        `postgresql://ops_astro_lookup_login.${STAGING}:pw-1@${POOLER}:6543/postgres?sslmode=require`,
      ],
      [
        'DATABASE_SIGN_IN_URL',
        `postgresql://ops_astro_sign_in_login.${STAGING}:pw-1@${POOLER}:6543/postgres?sslmode=require`,
      ],
      [
        'BACKUP_SOURCE_URL',
        `postgresql://ops_astro_backup_login.${STAGING}:pw-1@${POOLER}:5432/postgres?sslmode=require`,
      ],
      [
        'DATABASE_FORWARDER_URL',
        `postgresql://ops_astro_forwarder_login.${STAGING}:pw-1@${POOLER}:5432/postgres?sslmode=require`,
      ],
      [
        'DATABASE_UPKEEP_URL',
        `postgresql://ops_astro_upkeep_login.${STAGING}:pw-1@${POOLER}:5432/postgres?sslmode=require`,
      ],
      [
        'DATABASE_TRACE_URL',
        `postgresql://ops_astro_trace_login.${STAGING}:pw-1@${POOLER}:5432/postgres?sslmode=require`,
      ],
    ]);
    const [runtime] = loginAddresses(admin(STAGING), STAGING, 'before-reset', () => 'pw-2');
    expect(runtime?.address).toBe(
      `postgresql://ops_astro_api.${STAGING}:pw-2@${POOLER}:6543/postgres?sslmode=require`,
    );
  });
});

describe('S0-1 staging logins: a password reaches the database only as a SCRAM verifier', () => {
  it('builds the verifier Postgres checks a SCRAM-SHA-256 sign-in against', () => {
    const salt = Buffer.from('0123456789abcdef');
    const verifier = scramVerifier('pw-3', salt, 4096);
    const salted = pbkdf2Sync('pw-3', salt, 4096, 32, 'sha256');
    const stored = createHash('sha256')
      .update(createHmac('sha256', salted).update('Client Key').digest())
      .digest('base64');
    const server = createHmac('sha256', salted).update('Server Key').digest('base64');
    expect(verifier).toBe(`SCRAM-SHA-256$4096:${salt.toString('base64')}$${stored}:${server}`);
  });

  it("names no superuser, replication or bypass attribute in an alter: hosted Supabase's admin is not a superuser", () => {
    for (const step of ['before-reset', 'after-reset'] as const) {
      const alters = statementsFor(
        step,
        loginAddresses(admin(STAGING), STAGING, step, () => 'pw'),
      )
        .filter((statement) => statement.startsWith('alter role'))
        .join('\n');
      expect(alters).not.toMatch(/superuser|replication|bypassrls|createrole|createdb/u);
    }
  });

  it('never puts the password itself in a statement', () => {
    const addresses = loginAddresses(admin(STAGING), STAGING, 'after-reset', () => 'pw-plain');
    const statements = statementsFor('after-reset', addresses).join('\n');
    expect(statements).not.toContain('pw-plain');
    expect(statements.match(/password 'SCRAM-SHA-256\$4096:/gu)).toHaveLength(6);
  });
});

describe('S0-1 staging logins: each login made with no power of its own', () => {
  it('makes each login with no power of its own, in its one group', () => {
    const addresses = loginAddresses(admin(STAGING), STAGING, 'after-reset', () => 'pw');
    const statements = statementsFor('after-reset', addresses).join('\n');
    for (const role of [
      'ops_astro_lookup',
      'ops_astro_backup',
      'ops_astro_forwarder',
      'ops_astro_upkeep',
      'ops_astro_trace',
    ]) {
      expect(statements).toContain(
        `create role ${role}_login login nosuperuser nocreatedb nocreaterole nobypassrls ` +
          `noreplication noinherit`,
      );
      // The membership's own option decides inheriting since Postgres 16, set on every run.
      expect(statements).toContain(`grant ${role} to ${role}_login with inherit false`);
      expect(statements).toContain(
        `alter role ${role}_login with login noinherit password 'SCRAM-SHA-256$4096:`,
      );
    }
    const before = statementsFor(
      'before-reset',
      loginAddresses(admin(STAGING), STAGING, 'before-reset', () => 'pw'),
    ).join('\n');
    expect(before).toContain('create role ops_astro_app nologin');
    expect(before).toContain(
      'create role ops_astro_api login nosuperuser nocreatedb nocreaterole nobypassrls ' +
        'noreplication inherit',
    );
    expect(before).toContain('grant ops_astro_app to ops_astro_api with inherit true');
    expect(before).toContain("format('revoke temporary on database %I from public'");
  });
});

const existing = (overrides: Record<string, unknown> = {}) => ({
  rolname: 'ops_astro_lookup_login',
  powers: false,
  admin: false,
  groups: ['ops_astro_lookup'],
  ...overrides,
});

describe('S0-1 staging logins: a transaction left idle on a Vercel login ends', () => {
  it("sets each Vercel login to end a transaction idle 60 s, and leaves the M5's session logins alone", () => {
    for (const step of ['before-reset', 'after-reset'] as const) {
      const addresses = loginAddresses(admin(STAGING), STAGING, step, () => 'pw');
      const statements = statementsFor(step, addresses);
      for (const { login } of addresses) {
        const guard = `alter role ${login.role} set idle_in_transaction_session_timeout = '60s'`;
        if (login.port === 6543) expect(statements).toContain(guard);
        else expect(statements).not.toContain(guard);
      }
    }
  });
});

describe('S0-1 staging logins: a login already there with more than its one group is refused', () => {
  it('passes a login holding its own group only, or no login yet', () => {
    expect(loginsBeyondTheirGroup([existing()])).toBeUndefined();
    expect(loginsBeyondTheirGroup([])).toBeUndefined();
  });

  it('refuses a power, an admin option or any other group, naming the login only', () => {
    for (const overrides of [
      { powers: true },
      { admin: true },
      { groups: ['ops_astro_backup', 'ops_astro_lookup'] },
      { groups: [] },
    ]) {
      expect(loginsBeyondTheirGroup([existing(overrides)])).toBe(
        'ops_astro_lookup_login already holds more than its one group: drop it by hand, then run this again',
      );
    }
  });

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
