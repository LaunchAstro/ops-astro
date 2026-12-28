// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Cloud mail provisioning creates only its scoped inheriting login and a missing worker while off, preserves an existing verifier, refuses unsafe authority and enabled modes, and reports unsent staff and client invitation acts before queue preparation.
/* eslint-disable max-lines-per-function -- provisioning and restoration form one isolated role lifecycle */
import { describe, expect, it } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { provisionCloudMail } from '../../scripts/ops/cloud-mail-provision.ts';
import { cloudMailStatus } from '../../scripts/ops/cloud-mail-status.ts';
import { createFreshDatabase, databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { invite } from './c39-t-world.ts';
import {
  as,
  c,
  codeOf,
  inviteLogin,
  noDatabase,
  placed,
  send,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';

useClientLoginWorld();
const PASSWORD = 'synthetic-mail-login-password-00000001';

it.skipIf(noDatabase)(
  'provisions only an inheriting scoped login and missing worker while off, without rotating an existing login',
  async () => {
    const serverUrl = databaseUrlFromEnvironment();
    if (serverUrl === undefined) throw new Error('Missing isolated test database.');
    const server = connectAsAdmin(serverUrl);
    let ownLogin = false;
    const db = await createFreshDatabase({ part: 'cloud_mail_provision' });
    try {
      const existing = await server.execute(
        "select rolname from pg_roles where rolname = 'ops_astro_mail_login'",
      );
      if (existing.length > 0)
        throw new Error('The isolated test mail login name is already in use.');
      // Cleanup is authorised only after proving this test owns the otherwise absent role.
      ownLogin = true;
      const business = await insertBusiness(db.app, 'mail-provision-fixture');
      expect(
        await db.admin.execute("select id from actors where business_id = $1 and kind = 'worker'", [
          business,
        ]),
      ).toEqual([]);
      await provisionCloudMail(db.admin, business, PASSWORD);
      expect(
        await db.admin.execute(`select rolcanlogin, rolinherit, rolsuper, rolcreatedb,
      rolcreaterole, rolreplication, rolbypassrls from pg_roles where rolname = 'ops_astro_mail_login'`),
      ).toEqual([
        {
          rolcanlogin: true,
          rolinherit: true,
          rolsuper: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolreplication: false,
          rolbypassrls: false,
        },
      ]);
      expect(
        await db.admin.execute(`select g.rolname from pg_auth_members m
      join pg_roles g on g.oid = m.roleid join pg_roles r on r.oid = m.member
      where r.rolname = 'ops_astro_mail_login' order by g.rolname`),
      ).toEqual([{ rolname: 'ops_astro_mail' }]);
      // Keep even this synthetic verifier in Postgres; assertions receive only a boolean.
      await db.admin.execute(`create table ops.mail_verifier_fixture as
      select rolpassword from pg_authid where rolname = 'ops_astro_mail_login'`);
      // PostgreSQL grants a non-superuser role creator administrative membership only.
      await db.admin.execute(`grant ops_astro_mail_login to current_user
        with admin true, inherit false, set false`);
      await provisionCloudMail(db.admin, business, 'synthetic-different-password-00000002');
      expect(
        await db.admin.execute(`select r.rolpassword = f.rolpassword as unchanged
      from pg_authid r cross join ops.mail_verifier_fixture f where r.rolname = 'ops_astro_mail_login'`),
      ).toEqual([{ unchanged: true }]);
      expect(
        await db.admin.execute(
          "select count(*)::int as n from actors where business_id = $1 and kind = 'worker' and active",
          [business],
        ),
      ).toEqual([{ n: 1 }]);
      expect(await db.admin.execute('select mode from ops.mail_control')).toEqual([
        { mode: 'off' },
      ]);
      expect(await db.admin.execute('select id from ops.mail_jobs')).toEqual([]);
      await db.admin.execute(`grant ops_astro_mail_login to current_user with inherit true`);
      await expect(provisionCloudMail(db.admin, business, PASSWORD)).rejects.toThrow(
        'unexpected authority',
      );
      await db.admin.execute(`grant ops_astro_mail_login to current_user with inherit false`);
      await db.admin.execute(`grant ops_astro_mail_login to "${db.restrictedRole}"
        with admin true, inherit false, set false`);
      await expect(provisionCloudMail(db.admin, business, PASSWORD)).rejects.toThrow(
        'unexpected authority',
      );
      await db.admin.execute(`revoke ops_astro_mail_login from "${db.restrictedRole}"`);
      await db.admin.execute('alter role ops_astro_mail_login bypassrls');
      await expect(provisionCloudMail(db.admin, business, PASSWORD)).rejects.toThrow(
        'unexpected authority',
      );
      await db.admin.execute('alter role ops_astro_mail_login nobypassrls');
      await db.admin.execute('grant select on public.businesses to ops_astro_mail_login');
      await expect(provisionCloudMail(db.admin, business, PASSWORD)).rejects.toThrow(
        'unexpected authority',
      );
      await db.admin.execute('revoke select on public.businesses from ops_astro_mail_login');
      await db.admin.execute('grant ops_astro_mail to ops_astro_mail_login with admin option');
      await expect(provisionCloudMail(db.admin, business, PASSWORD)).rejects.toThrow(
        'unexpected authority',
      );
      await db.admin.execute('revoke admin option for ops_astro_mail from ops_astro_mail_login');
      await provisionCloudMail(db.admin, business, PASSWORD);
      await db.admin
        .execute(`update ops.mail_control set mode = 'owner_test', owner_test_job = gen_random_uuid(),
      owner_test_address_digest = repeat('a', 64)`);
      await expect(provisionCloudMail(db.admin, business, PASSWORD)).rejects.toThrow('Pause mail');
      await db.admin.execute(
        "update ops.mail_control set mode = 'live', release_classes = '{staff}', release_evidence = 'synthetic approval'",
      );
      await expect(provisionCloudMail(db.admin, business, PASSWORD)).rejects.toThrow('Pause mail');
    } finally {
      try {
        await db.drop();
      } finally {
        try {
          if (ownLogin) await server.execute('drop role if exists ops_astro_mail_login');
        } finally {
          await server.close();
        }
      }
    }
  },
);

describe.skipIf(noDatabase)('mail status before preparation', () => {
  it('counts staff and client invitation acts, including a client resend, while mail is off', async () => {
    const staff = await invite(c.admin);
    const client = await placed();
    const invited = await inviteLogin(c.admin, client);
    expect(codeOf(invited)).toBe('applied');
    const clientInvitation = String((invited as { recordId?: unknown }).recordId);
    const one = {
      kind: 'invitation',
      waiting: 1,
      mails: 1,
      stopped: 0,
      oldest_minutes: expect.any(Number) as number,
    };
    expect(await cloudMailStatus(w.db.admin)).toMatchObject({
      control: [{ mode: 'off', release_classes: [], test_reserved: false }],
      queues: [],
      waiting: [
        { recipient_class: 'client', ...one },
        { recipient_class: 'staff', ...one },
      ],
    });
    // The synthetic provider answers the first acts. No cloud mode is opened.
    expect(await send(staff)).toMatchObject({ ok: true });
    expect(await send(clientInvitation)).toMatchObject({ ok: true });
    expect(await cloudMailStatus(w.db.admin)).toMatchObject({ waiting: [] });
    expect(codeOf(await as(c.admin, 'client_login.resend', { clientId: client.clientId }))).toBe(
      'applied',
    );
    expect(await cloudMailStatus(w.db.admin)).toMatchObject({
      control: [{ mode: 'off' }],
      queues: [],
      waiting: [{ recipient_class: 'client', ...one }],
    });
    expect(
      await w.db.admin.execute(
        `select command from audit_events where subject_record_id = $1
      and outcome = 'applied' and command in ('client_login.invite', 'client_login.resend') order by command`,
        [clientInvitation],
      ),
    ).toEqual([{ command: 'client_login.invite' }, { command: 'client_login.resend' }]);
  });
});
