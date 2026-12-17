// SPDX-License-Identifier: AGPL-3.0-only
//
// The staff tool's admission (scripts/ops/add-staff-admit.ts), on a migrated
// database as production's project: it writes the person, acting identity,
// confirmed address with the operator's provenance, login, link, membership,
// the staff preset and three audit events, attributed to the authoriser, and
// closes its receipt in that transaction. Password recovery finds the login by
// its address. A dry run keeps nothing and calls no provider. It refuses,
// before any provider call, an authoriser without the authority and an
// address another business, a pending invitation or another person holds. A
// stop after the provider user was made resumes without a second user; two
// runs at once admit once; two admissions bound to one subject admit one.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { resetLoginsAt } from '../../packages/core-custody/src/password-reset-login.ts';
import { standingOf } from '../../packages/core-records/src/identity/login-resolution.ts';
import { ACCESS_PRESETS } from '../../packages/core-wire/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { insertIdentifier, insertPerson } from '../identity/fixture.ts';
import {
  admitArgs,
  counts,
  freshAddress,
  makeWorld,
  receiptsOf,
  runStaff,
  staffMember,
  type World,
} from './add-staff.fixture.ts';

const serverUrl = databaseUrlFromEnvironment();
// The pooler's name reaches this server on loopback, as in the command's own process.
await import(new URL('../support/pooler-at-loopback.mjs', import.meta.url).href);
Reflect.set(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback'), true);

let world: World;
const live = it.skipIf(serverUrl === undefined);

/** The staff member admitted at `address`, as the rows say. */
async function admittedAt(address: string) {
  const [row] = await world.db.admin.execute<{
    person_id: string;
    login_id: string;
    subject: string;
    linked_by: string;
    role_key: string;
    source_system: string;
    source_id: string;
    receipt: string;
  }>(
    `select r.person_id, r.login_id, l.subject, m.linked_by_actor_id as linked_by, ms.role_key,
            i.source_system, i.source_id, r.id as receipt
       from ops.staff_provisions r
       join public.logins l on l.business_id = r.business_id and l.id = r.login_id
       join public.person_logins m on m.business_id = r.business_id and m.login_id = r.login_id
       join public.memberships ms on ms.business_id = r.business_id and ms.person_id = r.person_id
       join public.person_identifiers i on i.business_id = r.business_id and i.person_id = r.person_id
      where r.address = $1 and r.phase = 'admitted' and i.kind = 'email'
        and i.review_state = 'confirmed'`,
    [address],
  );
  return row;
}

beforeAll(async () => {
  if (serverUrl !== undefined) world = await makeWorld(serverUrl);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await world.close();
});

/** Admits a fresh address, checking the run's words; the rows it wrote. */
async function admitted(): Promise<{
  address: string;
  row: Awaited<ReturnType<typeof admittedAt>>;
}> {
  const address = freshAddress();
  const run = await runStaff(world, admitArgs(world, address));
  expect(run.printed).toMatch(/^add-staff: admit done: Len Example is person /u);
  expect(run.status).toBe(0);
  for (const value of [address, ...world.secrets]) expect(run.printed).not.toContain(value);
  return { address, row: await admittedAt(address) };
}

live('admits a staff member with the staff preset, attributed to the authoriser', async () => {
  const { row } = await admitted();
  expect(row).toMatchObject({
    linked_by: world.nora.actor,
    role_key: 'member',
    source_system: 'operator',
    source_id: row?.receipt,
  });
  expect(world.provider.users.get(row?.subject ?? '')?.app_metadata).toStrictEqual({
    ops_astro_staff_provision: row?.receipt,
  });
  const grants = await world.db.admin.execute<{ key: string; by: string }>(
    `select collection || ':' || action as key, granted_by_actor_id as by from public.grants
      where subject_kind = 'person' and subject_id = $1 and revoked_at is null order by granted_at`,
    [row?.person_id],
  );
  expect(grants.map((one) => one.key)).toStrictEqual([...(ACCESS_PRESETS['staff'] ?? [])]);
  expect(new Set(grants.map((one) => one.by))).toStrictEqual(new Set([world.nora.actor]));
  const events = await world.db.admin.execute(
    `select command, actor_id as actor, subject_record_id as subject from public.audit_events
      where business_id = $1 order by seq desc limit 3`,
    [world.alpha],
  );
  const [worker] = await world.db.admin.execute<{ id: string }>(
    `select id from public.actors where business_id = $1 and kind = 'worker'`,
    [world.alpha],
  );
  expect(events.toReversed()).toEqual([
    { command: 'operator.staff_admit', actor: world.nora.actor, subject: row?.person_id },
    { command: 'login.create', actor: worker?.id, subject: row?.login_id },
    { command: 'access.grant_preset', actor: world.nora.actor, subject: row?.person_id },
  ]);
});

live('password recovery and sign-in find the staff member; a rerun writes nothing', async () => {
  const { address, row } = await admitted();
  const found = await world.db.app.withBusiness(world.alpha, async (tx) => ({
    recovery: await resetLoginsAt(tx, address.toUpperCase()),
    standing: await standingOf(
      tx,
      { provider: 'supabase', subject: row?.subject ?? '' },
      'enrolling',
    ),
  }));
  expect(found.recovery).toEqual([{ id: row?.login_id, subject: row?.subject, address }]);
  expect(found.standing).toMatchObject({ personId: row?.person_id, roleKey: 'member' });
  const after = await counts(world);
  const made = world.provider.made.length;
  const again = await runStaff(world, admitArgs(world, address));
  expect(again.printed).toMatch(/^add-staff: already admitted/u);
  expect(await counts(world)).toStrictEqual(after);
  expect(world.provider.made.length).toBe(made);
});

live('a dry run judges and writes everything, keeps nothing, and calls no provider', async () => {
  const before = await counts(world);
  const made = world.provider.made.length;
  const run = await runStaff(world, admitArgs(world, freshAddress(), ['--dry-run']));
  expect(run.printed).toMatch(/^add-staff: admit dry run passed, nothing was kept: Len Example/u);
  expect(run.status).toBe(0);
  expect(await counts(world)).toStrictEqual(before);
  expect(world.provider.made.length).toBe(made);
});

live('refuses before any provider call or receipt when a rule fails', async () => {
  const held = freshAddress();
  const pending = freshAddress();
  const here = freshAddress();
  await world.db.app.withBusiness(world.beta, async (tx) => {
    const other = await staffMember(tx, 'Bea');
    await insertIdentifier(tx, other.person, held);
    await tx.query(`update person_identifiers set review_state = 'confirmed' where value = $1`, [
      held,
    ]);
  });
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await tx.query(
      `insert into invitations (business_id, id, person_id, address, role_key, created_by_actor_id, expires_at)
       values ($1, gen_random_uuid(), $2, $3, 'member', $4, now() + interval '1 day')`,
      [tx.businessId, await insertPerson(tx, 'Ivy'), pending, world.nora.actor],
    );
    const card = await staffMember(tx, 'Cara');
    await insertIdentifier(tx, card.person, here);
    await tx.query(`update person_identifiers set review_state = 'confirmed' where value = $1`, [
      here,
    ]);
  });
  const before = await counts(world);
  const made = world.provider.made.length;
  const cases: [string[], RegExp][] = [
    [admitArgs(world, held), /LOGIN_HELD_ELSEWHERE/u],
    [admitArgs(world, pending), /an invitation here is pending/u],
    [admitArgs(world, here), /another person of this business already holds/u],
    [admitArgs(world, freshAddress()).with(8, world.owen.person), /--granted-by-person is not/u],
    [admitArgs(world, freshAddress()).with(8, randomUUID()), /--granted-by-person is not/u],
    [admitArgs(world, freshAddress()).with(2, 'gamma'), /no business has that key/u],
  ];
  for (const [args, refusal] of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one refusal after another
    const run = await runStaff(world, args);
    expect(run.printed).toMatch(refusal);
    expect(run.status).toBe(1);
  }
  expect(await counts(world)).toStrictEqual(before);
  expect(world.provider.made.length).toBe(made);
});

live('refuses a provider user it did not make, keeping its reservation', async () => {
  const address = freshAddress();
  const stranger = randomUUID();
  world.provider.users.set(stranger, {
    id: stranger,
    email: address,
    email_confirmed_at: new Date().toISOString(),
    app_metadata: {},
  });
  const run = await runStaff(world, admitArgs(world, address));
  expect(run.printed).toMatch(/was not made by this admission/u);
  expect(run.status).toBe(1);
  const receipt = (await receiptsOf(world)).find((one) => one['address'] === address);
  expect(receipt).toMatchObject({ phase: 'reserved', provider_subject: null });
  expect(await admittedAt(address)).toBeUndefined();
});

live('a stop after the provider user was made resumes without a second user', async () => {
  const address = freshAddress();
  const made = world.provider.made.length;
  const crashed = await runStaff(world, admitArgs(world, address), {
    at: (point) =>
      point === 'provider'
        ? Promise.reject(new Error('crash after the provider made the user'))
        : Promise.resolve(),
  });
  expect(crashed.status).toBe(1);
  expect(crashed.printed).toMatch(/run the same line again to resume/u);
  const open = (await receiptsOf(world)).find((one) => one['address'] === address);
  expect(open).toMatchObject({ phase: 'reserved' });
  const resumed = await runStaff(world, admitArgs(world, address));
  expect(resumed.status).toBe(0);
  expect(world.provider.made.length).toBe(made + 1);
  const row = await admittedAt(address);
  expect(row?.subject).toBe(world.provider.made.at(-1));
  expect((await receiptsOf(world)).filter((one) => one['address'] === address)).toHaveLength(1);
});

live('a rerun with other arguments does not take over an open admission', async () => {
  const address = freshAddress();
  await runStaff(world, admitArgs(world, address), {
    at: (point) =>
      point === 'user_made'
        ? Promise.reject(new Error('crash after the subject was kept'))
        : Promise.resolve(),
  });
  const other = await runStaff(world, admitArgs(world, address).with(4, 'Somebody Else'));
  expect(other.printed).toMatch(/started with other arguments/u);
  expect(other.status).toBe(1);
  const resumed = await runStaff(world, admitArgs(world, address));
  expect(resumed.status).toBe(0);
  expect(await admittedAt(address)).toBeDefined();
});

live('two runs for one address at once admit once, with one provider user', async () => {
  const address = freshAddress();
  const made = world.provider.made.length;
  const runs = await Promise.all([
    runStaff(world, admitArgs(world, address)),
    runStaff(world, admitArgs(world, address)),
  ]);
  expect(runs.map((one) => one.status)).toStrictEqual([0, 0]);
  // The second resumes the first's receipt, or finds it closed: one admission either way.
  const receipts = runs.map((one) => /receipt ([0-9a-f-]{36})/u.exec(one.printed)?.[1]);
  expect(receipts[0]).toBeDefined();
  expect(receipts[1]).toBe(receipts[0]);
  expect(world.provider.made.length).toBe(made + 1);
  const people = await world.db.admin.execute(
    `select 1 from public.person_identifiers where value = $1`,
    [address],
  );
  expect(people).toHaveLength(1);
});

live(
  'two admissions bound to one subject at once: one is admitted, the other refused',
  async () => {
    const shared = randomUUID();
    const [first, second] = [freshAddress(), freshAddress()];
    world.provider.subjectFor = () => shared;
    try {
      // The stand-in gives both addresses the one id; the second's user overwrites the first's.
      const runs = await Promise.all([
        runStaff(world, admitArgs(world, first)),
        runStaff(world, admitArgs(world, second)),
      ]);
      expect(runs.map((one) => one.status).toSorted()).toStrictEqual([0, 1]);
    } finally {
      world.provider.subjectFor = () => randomUUID();
    }
    const logins = await world.db.admin.execute(`select 1 from public.logins where subject = $1`, [
      shared,
    ]);
    expect(logins).toHaveLength(1);
  },
);
