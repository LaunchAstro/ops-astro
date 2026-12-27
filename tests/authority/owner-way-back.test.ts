// SPDX-License-Identifier: AGPL-3.0-only
//
// The way back for one named owner who has lost their authenticator (#4075):
// the recovery login leaves a request, the endings worker carries it out in
// one transaction, and what became of it is read from the reset row alone.

import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it as test } from 'vitest';
import { recoverNamedOwner } from '../../apps/endings/owner-recovery.ts';
import {
  enrolSecondFactor,
  verifySecondFactor,
  type FactorCaller,
} from '../../packages/core-commands/src/commands/account-factor.ts';
import type { FactorProvider } from '../../packages/core-commands/src/commands/account-factor-provider.ts';
import { connect, lockAccess, type Database } from '../../packages/core-records/src/index.ts';
import { recordFactorRemoved } from '../../packages/core-records/src/identity/second-factor.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, nowSeconds, useEndAccessWorld } from './c58-end-access-world.ts';
import { liveInBravo, served, withFactor, type Enrolled } from './c59-factor-reset-world.ts';
import {
  age,
  ask,
  asRecovery,
  namedOwner,
  providerRemoves,
  ROLE,
  setRole,
  state,
} from './owner-way-back-world.ts';

useEndAccessWorld();

let wide: Database;
beforeAll(() => {
  if (serverUrl !== undefined)
    wide = connect(harness.world.db.appUrl, { source: 'runtime', max: 4 });
});
afterAll(async () => {
  await wide?.close();
});

const pass = async (): Promise<number> => await recoverNamedOwner(harness.world.db.admin, wide);

const query = async <T>(text: string, values: readonly unknown[] = []): Promise<readonly T[]> =>
  await harness.world.db.admin.execute<T & Record<string, unknown>>(text, [...values]);

const factorStatus = async (owner: Enrolled): Promise<string | undefined> =>
  (
    await query<{ status: string }>(
      'select status from public.second_factors where provider_factor_id = $1',
      [owner.factorId],
    )
  )[0]?.status;

const resetsOf = async (owner: Enrolled): Promise<number> =>
  (
    await query<{ n: number }>(
      `select count(*)::int as n from public.factor_resets
        where person_id = $1 and recovery_request_id is not null`,
      [owner.person.personId],
    )
  )[0]?.n ?? -1;

const done = Promise.resolve({ ok: true, value: undefined } as const);
/** A sign-in service that proves 123456 alone. */
const provider: FactorProvider = {
  verifiedFactors: () => Promise.resolve({ ok: true, value: [] }),
  enrol: () =>
    Promise.resolve({
      ok: true,
      value: { factorId: randomUUID(), qrCode: 'data:image/svg+xml,', secret: 'S', uri: 'u' },
    }),
  verify: (_token, _factor, code) =>
    Promise.resolve(
      code === '123456'
        ? { ok: true, value: { accessToken: 'a', refreshToken: 'r', expiresIn: 3600 } }
        : { ok: false, fault: 'refused' },
    ),
  remove: () => done,
  signOut: () => done,
};

/** What the state function says of the last request, owned by a role with `bypass`; undone after. */
const under = async (bypass: string): Promise<string> =>
  await harness.world.db.admin
    .transaction(async (execute) => {
      await execute(`create role way_back_owner nologin ${bypass}`);
      await execute('grant usage, create on schema ops to way_back_owner');
      await execute('grant usage on schema public to way_back_owner');
      await execute('grant select on all tables in schema public, ops to way_back_owner');
      await execute('alter function ops.owner_recovery_state() owner to way_back_owner');
      const [row] = await execute('select last from ops.owner_recovery_state()');
      throw new Error(`said ${String((row as { last: string }).last)}`);
    })
    .catch((error: unknown) => (error as Error).message);

const it = serverUrl === undefined ? test.skip : test;

it('a request is carried out once: factor off, sessions ended, recorded, then done by the provider', async () => {
  const owner = await namedOwner('ann');
  expect((await state())[0]).toBeNull();
  expect(await ask()).toBe('asked');
  expect(await state()).toEqual(['already-asked', 'asked']);
  expect(await pass()).toBe(1);
  expect(await state()).toEqual(['provider-step-owed', 'recorded']);
  expect(await factorStatus(owner)).toBe('removed');
  expect((await served(owner.token)).status).toBe(401);
  expect(await providerRemoves()).toContain(owner.factorId);
  expect(await state()).toEqual(['recovered-lately', 'done']);
  expect(await pass()).toBe(0);
  expect(await resetsOf(owner)).toBe(1);
  const events = await query<{ outcome: string; asked: boolean; own: boolean }>(
    `select a.outcome, a.operation_id = f.recovery_request_id::text as asked,
              a.actor_id = $2::uuid as own
         from public.audit_events a, public.factor_resets f
        where a.command = 'owner.reset_by_recovery_login' and f.person_id = $1::uuid
          and a.actor_id = f.reset_by_actor_id`,
    [owner.person.personId, owner.person.actorId],
  );
  expect(events).toEqual([{ outcome: 'applied', asked: true, own: true }]);
});

it('wrong codes tried before it do not lock the new phone', async () => {
  const owner = await namedOwner('bob');
  const caller = (): FactorCaller => ({
    database: wide,
    businessId: harness.world.alpha,
    presented: {
      ...owner.person.presented,
      assurance: { level: 'aal1', signedInAt: nowSeconds(), factorAt: null },
    },
    accessToken: 'aal1-access-token',
  });
  const answers: string[] = [];
  for (const code of ['1', '2', '3', '4', '5', '6'].map((n) => n.repeat(6))) {
    // oxlint-disable-next-line no-await-in-loop -- one code after another
    const answer = await verifySecondFactor(caller(), { code }, provider);
    answers.push('code' in answer ? answer.code : 'served');
  }
  expect(answers.at(-1)).toBe('SECOND_FACTOR_LOCKED');
  expect(await ask()).toBe('asked');
  expect(await pass()).toBe(1);
  expect('code' in (await enrolSecondFactor(caller(), provider))).toBe(false);
  expect('code' in (await verifySecondFactor(caller(), { code: '123456' }, provider))).toBe(false);
});

it('a request dies after ten minutes and closes nothing: another may be asked for', async () => {
  const owner = await namedOwner('cid');
  expect(await ask()).toBe('asked');
  await age('10 minutes');
  expect(await pass()).toBe(0);
  expect(await state()).toEqual([null, 'lapsed']);
  expect(await factorStatus(owner)).toBe('verified');
  expect(await ask()).toBe('asked');
  expect(await pass()).toBe(1);
});

it('a request that runs out while the worker waits for the lock does nothing', async () => {
  const owner = await namedOwner('dot');
  expect(await ask()).toBe('asked');
  await age('9 minutes 57 seconds');
  let held!: () => void;
  const holding = new Promise<void>((resolve) => {
    held = resolve;
  });
  const holder = wide.withBusiness(harness.world.alpha, async (tx) => {
    await lockAccess(tx);
    held();
    await pause(4000);
  });
  await holding;
  expect(await pass()).toBe(0);
  await holder;
  expect(await factorStatus(owner)).toBe('verified');
  expect(await resetsOf(owner)).toBe(0);
});

it('a request holds only for the factor that stood when it was asked', async () => {
  const owner = await namedOwner('eve');
  expect(await ask()).toBe('asked');
  const { personId, presented } = owner.person;
  await wide.withBusiness(harness.world.alpha, async (tx) => {
    const [row] = await tx.query<{ id: string }>(
      'select id from public.second_factors where provider_factor_id = $1',
      [owner.factorId],
    );
    await recordFactorRemoved(tx, {
      personId,
      factorId: row?.id ?? '',
      subject: presented.subject,
    });
  });
  const next = await withFactor(owner.person);
  expect(await pass()).toBe(0);
  expect(await factorStatus({ ...owner, factorId: next })).toBe('verified');
});

it('two requests at once are one, and two workers carry it out once', async () => {
  const owner = await namedOwner('fay');
  expect((await Promise.all([ask(), ask()])).toSorted()).toEqual(['already-asked', 'asked']);
  const [one, two] = await Promise.all([pass(), pass()]);
  expect(one + two).toBe(1);
  expect(await resetsOf(owner)).toBe(1);
});

it('it is refused, with its reason, wherever it may not be', async () => {
  const owner = await namedOwner('gus');
  const { personId, presented } = owner.person;
  await setRole(personId, 'admin');
  expect(await ask()).toBe('not-an-active-owner');
  await setRole(personId, 'owner');
  expect(await ask()).toBe('asked');
  // Judged again by the worker: an owner no more since they asked.
  await setRole(personId, 'admin');
  expect(await pass()).toBe(0);
  await setRole(personId, 'owner');
  await age('1 hour');
  await liveInBravo(presented.subject);
  expect(await ask()).toBe('login-in-a-second-business');

  const bare = await namedOwner('hal');
  await query(
    'update public.second_factors set status = $2, removed_at = now() where provider_factor_id = $1',
    [bare.factorId, 'removed'],
  );
  expect(await ask()).toBe('no-second-step');
  await query('delete from ops.owner_recovery');
  expect(await ask()).toBe('not-named');
});

it('nobody but the recovery role runs the two functions, and nobody but the owner of the tables touches them', async () => {
  const tables = ['ops.owner_recovery', 'ops.owner_recovery_requests'];
  const calls = ['select * from ops.owner_recovery_state()', 'select ops.ask_owner_recovery()'];
  const touches = tables.flatMap((table) => [
    `select 1 from ${table}`,
    `insert into ${table} default values`,
    `update ${table} set business_id = business_id`,
    `delete from ${table}`,
  ]);
  const nobody = harness.world.db.restrictedRole;
  const wrong: string[] = [];
  const refused = async (role: string, text: string): Promise<void> => {
    const answer = await harness.world.db.admin
      .transaction(async (execute) => {
        await execute(`grant usage on schema ops to "${nobody}"`);
        await execute(`set local role "${role}"`);
        await execute(text);
        throw new Error('it ran');
      })
      .catch((error: unknown) => String((error as { code?: unknown }).code ?? error));
    if (answer !== '42501') wrong.push(`${role}: ${text}: ${answer}`);
  };
  const others = [
    'select 1 from public.people',
    'select 1 from public.factor_resets',
    'select 1 from public.logins',
  ];
  for (const [role, texts] of [
    [nobody, [...touches, ...calls]],
    ['ops_astro_app', [...touches, ...calls]],
    [ROLE, [...touches, ...others]],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one try at a time
    for (const text of texts) await refused(role, text);
  }
  expect(wrong).toEqual([]);
  expect(await asRecovery('select 1 as one')).toHaveLength(1);
});

it('a request is never changed, not even by the owner of its table', async () => {
  await namedOwner('ivy');
  expect(await ask()).toBe('asked');
  for (const text of [
    'update ops.owner_recovery_requests set asked_at = now()',
    'delete from ops.owner_recovery_requests',
  ]) {
    // oxlint-disable-next-line no-await-in-loop
    await expect(query(text)).rejects.toMatchObject({ code: '55000' });
  }
});

it('a done reset reads as done under an owner like the hosted one, and never as lapsed under a lesser one', async () => {
  await namedOwner('jon');
  expect(await ask()).toBe('asked');
  expect(await pass()).toBe(1);
  await providerRemoves();
  expect(await under('bypassrls')).toBe('said done');
  expect(await under('nobypassrls')).toMatch(/row-level security/u);
});
