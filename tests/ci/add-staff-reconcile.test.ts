// SPDX-License-Identifier: AGPL-3.0-only
//
// The staff tool's correction (scripts/ops/add-staff-reconcile.ts): for a
// staff login the first version made, with no confirmed address, receipt or
// audit, it checks the provider's user first, then adds the address confirmed
// with the operator's provenance, a `reconcile` receipt and one audit event by
// the authoriser, in one transaction, and changes nothing the first version
// wrote. Password recovery then finds the login. A second run writes nothing;
// two at once write once; a dry run keeps nothing; and it refuses a provider
// address that differs or is unconfirmed, a subject that is no staff login
// here, a person holding another address, an address another business
// holds, and an authoriser without the authority.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { resetLoginsAt } from '../../packages/core-custody/src/password-reset-login.ts';
import { issueGrant, type Action } from '../../packages/core-records/src/authority/grants.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { insertIdentifier } from '../identity/fixture.ts';
import {
  counts,
  freshAddress,
  makeWorld,
  reconcileArgs,
  runStaff,
  staffMember,
  type World,
} from './add-staff.fixture.ts';

const serverUrl = databaseUrlFromEnvironment();
await import(new URL('../support/pooler-at-loopback.mjs', import.meta.url).href);
Reflect.set(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback'), true);

let world: World;
const live = it.skipIf(serverUrl === undefined);
const PRESET = [
  'task:read',
  'task:write',
  'time:write',
  'task:comment',
  'person:read',
  'docs:read',
];

/** A staff member as the first version left them, and their provider user. */
async function firstVersionStaff(
  address: string,
  user: { email?: string; confirmed?: boolean } = {},
): Promise<{ person: string; login: string; subject: string }> {
  const made = await world.db.app.withBusiness(world.alpha, async (tx) => {
    const member = await staffMember(tx, 'Len');
    for (const key of PRESET) {
      const [collection = '', action] = key.split(':') as [string, Action];
      // oxlint-disable-next-line no-await-in-loop -- one grant after another, as the first version did
      await issueGrant(tx, [], {
        subject: { kind: 'person', id: member.person },
        scope: { kind: 'business', id: null },
        collection,
        action,
        parentGrantId: null,
        grantedByActorId: world.owen.actor,
      });
    }
    return member;
  });
  world.provider.users.set(made.subject, {
    id: made.subject,
    email: user.email ?? address,
    email_confirmed_at: user.confirmed === false ? null : new Date().toISOString(),
    app_metadata: {},
  });
  return made;
}

/** The logins password recovery finds at `address` in alpha. */
const recoveryFinds = async (address: string): Promise<readonly unknown[]> =>
  await world.db.app.withBusiness(world.alpha, async (tx) => await resetLoginsAt(tx, address));

/** What the first version wrote for `person`, which a correction never changes. */
async function history(person: string): Promise<unknown> {
  return await world.db.admin.execute(
    `select (select json_agg(json_build_object('id', g.id, 'by', g.granted_by_actor_id, 'at', g.granted_at)
               order by g.id) from public.grants g where g.subject_id = $1) as grants,
            (select json_agg(json_build_object('id', m.id, 'by', m.linked_by_actor_id) order by m.id)
               from public.person_logins m where m.person_id = $1) as links,
            (select json_agg(m.id order by m.id) from public.memberships m where m.person_id = $1) as memberships`,
    [person],
  );
}

beforeAll(async () => {
  if (serverUrl !== undefined) world = await makeWorld(serverUrl);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await world.close();
});

live('records the confirmed address, a receipt and one audit event, once', async () => {
  const address = freshAddress();
  const len = await firstVersionStaff(address);
  const before = await history(len.person);
  expect(await recoveryFinds(address)).toHaveLength(0);
  const run = await runStaff(world, reconcileArgs(world, address, len.subject));
  expect(run.printed).toMatch(/^add-staff: reconcile done: person /u);
  expect(run.status).toBe(0);
  for (const value of [address, ...world.secrets]) expect(run.printed).not.toContain(value);
  const [receipt] = await world.db.admin.execute<{ id: string }>(
    `select id from ops.staff_provisions where login_id = $1 and kind = 'reconcile'
        and phase = 'reconciled' and granted_by_person_id = $2 and granted_by_actor_id = $3
        and person_id = $4 and provider_subject = $5 and closed_at is not null`,
    [len.login, world.nora.person, world.nora.actor, len.person, len.subject],
  );
  expect(receipt).toBeDefined();
  const identifiers = await world.db.admin.execute(
    `select value, source_system, source_id, review_state from public.person_identifiers
      where person_id = $1`,
    [len.person],
  );
  expect(identifiers).toEqual([
    {
      value: address,
      source_system: 'operator',
      source_id: receipt?.id,
      review_state: 'confirmed',
    },
  ]);
  const events = await world.db.admin.execute(
    `select actor_id as actor, subject_record_id as subject from public.audit_events
      where command = 'operator.staff_reconcile' and operation_id = $1`,
    [`operator.staff_reconcile:${receipt?.id}`],
  );
  expect(events).toEqual([{ actor: world.nora.actor, subject: len.person }]);
  expect(await recoveryFinds(address)).toEqual([{ id: len.login, subject: len.subject, address }]);
  expect(await history(len.person)).toEqual(before);
  const after = await counts(world);
  const again = await runStaff(world, reconcileArgs(world, address, len.subject));
  expect(again.printed).toMatch(/^add-staff: already reconciled/u);
  expect(again.status).toBe(0);
  expect(await counts(world)).toStrictEqual(after);
});

live('a dry run judges and writes everything and keeps nothing', async () => {
  const address = freshAddress();
  const len = await firstVersionStaff(address);
  const before = await counts(world);
  const run = await runStaff(world, reconcileArgs(world, address, len.subject, ['--dry-run']));
  expect(run.printed).toMatch(/^add-staff: reconcile dry run passed, nothing was kept: person /u);
  expect(run.status).toBe(0);
  expect(await counts(world)).toStrictEqual(before);
});

live('two corrections of one subject at once write once', async () => {
  const address = freshAddress();
  const len = await firstVersionStaff(address);
  const runs = await Promise.all([
    runStaff(world, reconcileArgs(world, address, len.subject)),
    runStaff(world, reconcileArgs(world, address, len.subject)),
  ]);
  expect(runs.map((one) => one.status)).toStrictEqual([0, 0]);
  expect(runs.filter((one) => /already reconciled/u.test(one.printed))).toHaveLength(1);
  const receipts = await world.db.admin.execute(
    'select 1 from ops.staff_provisions where login_id = $1',
    [len.login],
  );
  expect(receipts).toHaveLength(1);
  const identifiers = await world.db.admin.execute(
    'select 1 from public.person_identifiers where person_id = $1',
    [len.person],
  );
  expect(identifiers).toHaveLength(1);
});

live(
  'refuses, writing nothing, when the provider, the login, the person or the address disagree',
  async () => {
    const differs = await firstVersionStaff(freshAddress(), { email: freshAddress() });
    const unconfirmed = freshAddress();
    const pending = await firstVersionStaff(unconfirmed, { confirmed: false });
    const other = freshAddress();
    const holder = await firstVersionStaff(other);
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await insertIdentifier(tx, holder.person, freshAddress());
      await tx.query(
        `update person_identifiers set review_state = 'confirmed' where person_id = $1`,
        [holder.person],
      );
    });
    const elsewhere = freshAddress();
    const held = await firstVersionStaff(elsewhere);
    await world.db.app.withBusiness(world.beta, async (tx) => {
      const bea = await staffMember(tx, 'Bea');
      await insertIdentifier(tx, bea.person, elsewhere);
      await tx.query(`update person_identifiers set review_state = 'confirmed' where value = $1`, [
        elsewhere,
      ]);
    });
    const stranger = randomUUID();
    world.provider.users.set(stranger, {
      id: stranger,
      email: 'stranger@example.test',
      email_confirmed_at: new Date().toISOString(),
      app_metadata: {},
    });
    const before = await counts(world);
    const cases: [string[], RegExp][] = [
      [reconcileArgs(world, freshAddress(), differs.subject), /--email is not the provider's/u],
      [reconcileArgs(world, unconfirmed, pending.subject), /has not confirmed/u],
      [reconcileArgs(world, freshAddress(), randomUUID()), /no user with that subject/u],
      [reconcileArgs(world, 'stranger@example.test', stranger), /not one live login of this/u],
      [reconcileArgs(world, other, holder.subject), /already holds another confirmed address/u],
      [reconcileArgs(world, elsewhere, held.subject), /LOGIN_HELD_ELSEWHERE/u],
      [
        reconcileArgs(world, other, holder.subject).with(8, world.owen.person),
        /--granted-by-person is not/u,
      ],
    ];
    for (const [args, refusal] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal after another
      const run = await runStaff(world, args);
      expect(run.printed).toMatch(refusal);
      expect(run.status).toBe(1);
    }
    expect(await counts(world)).toStrictEqual(before);
  },
);
