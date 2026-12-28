// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: An upgrade preserves first-password work for a second login when historical password audits identify only its person
/* eslint-disable max-lines-per-function -- the upgrade is one before-and-after proof */
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { writeAuditEvent } from '../../packages/core-commands/src/commands/audit.ts';
import { OWED } from '../../packages/core-custody/src/password-link-rows.ts';
import { createEmptyDatabase, databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { insertBusiness, insertLogin, insertMapping } from '../identity/fixture.ts';
import { enrol } from '../commands/fixture.ts';

const upgrade = '20261211103521_hosted_password_dispatch';

it.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a person-only historical password audit never completes another login during upgrade',
  async () => {
    const db = await createEmptyDatabase({ part: 'password_completion_upgrade' });
    try {
      const migrations = readMigrations('migrations');
      await applyMigrations(
        db.admin,
        migrations.filter((entry) => entry.version < upgrade),
      );
      const business = await insertBusiness(db.app, `upgrade-${randomUUID()}`);
      const person = await enrol(db.app, business, 'Synthetic two-login person');
      const invitation = randomUUID();
      const provision = randomUUID();
      const link = randomUUID();
      await db.app.withBusiness(business, async (tx) => {
        const login = await insertLogin(tx, randomUUID());
        await insertMapping(tx, login, person.personId, person.actorId);
        await tx.query(
          `insert into invitations
            (business_id,id,person_id,role_key,address,state,expires_at,created_by_actor_id,ended_at)
           values ($1,$2,$3,'member','second@example.test','accepted',now()+interval '1 day',$4,now())`,
          [business, invitation, person.personId, person.actorId],
        );
        await tx.query(
          `insert into login_provisions (business_id,id,invitation_id,login_id,state)
           values ($1,$2,$3,$4,'done')`,
          [business, provision, invitation, login],
        );
        await tx.query(
          `insert into first_password_links (business_id,id,provision_id,login_id)
           values ($1,$2,$3,$4)`,
          [business, link, provision, login],
        );
      });
      // The first login changed its password. This historical audit names only the person.
      await db.app.withBusiness(
        business,
        async (tx) =>
          await writeAuditEvent(tx, {
            actorId: person.actorId,
            command: 'account.password_changed',
            outcome: 'applied',
            payloadDigest: 'a'.repeat(64),
          }),
      );
      await db.closeSessions();
      await applyMigrations(db.admin, migrations);
      const rows = await db.app.withBusiness(
        business,
        async (tx) =>
          await tx.query<{ completed: boolean; owed: boolean }>(
            `select f.completed_at is not null as completed, ${OWED} as owed
             from first_password_links f where f.business_id=$1 and f.id=$4`,
            [business, [], 5, link],
          ),
      );
      expect(rows.map(({ completed, owed }) => ({ completed, owed }))).toEqual([
        { completed: false, owed: true },
      ]);
    } finally {
      await db.drop();
    }
  },
  180_000,
);
