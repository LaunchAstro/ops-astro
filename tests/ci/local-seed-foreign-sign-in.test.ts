// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: the made-up guard refuses a sign-in auth:seed did not write, even at a made-up .local address: one written before auth:seed, one at a seed address auth:seed did not create, and one written between documented runs
//
// The made-up guard refuses a sign-in `auth:seed` did not write, even
// at a made-up `.local` address: one written before `auth:seed` runs, one at a
// seed address that `auth:seed` did not create, and one written between two
// documented runs. Run on the
// documented-order harness (local-seed-documented-order.fixture.ts).

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from './staging-no-production-data.fixture.ts';
import { productionSigns } from '../../scripts/ops/made-up-only.ts';
import {
  closeWorld,
  failed,
  keys,
  openWorld,
  startAsDocumented,
  type World,
} from './local-seed-documented-order.fixture.ts';

let world: World | undefined;
afterEach(async () => {
  if (world) await closeWorld(world);
  world = undefined;
});

describe.skipIf(serverUrl === undefined)(
  'the local seed refuses a sign-in auth:seed did not write',
  () => {
    refusedBeforeAuthSeed();
    refusedBetweenRuns();
    admitsTheSeedsOwn();
    refusesAReplacedSignInId();
    refusesAnInterruptedCreate();
    refusesAnIdFromAFailedCreate();
    refusesAChangedAddress();
    refusesAnExtraHarnessLogin();
  },
);

function refusedBeforeAuthSeed(): void {
  it('a local-address sign-in written before auth:seed is refused at db:seed', async () => {
    world = await openWorld();
    const w = world;
    const ran = await startAsDocumented(w, {
      'auth:seed': () =>
        w.db!.admin.execute('insert into auth.users (id, email) values ($1, $2)', [
          randomUUID(),
          `shared-account.${randomUUID().slice(0, 8)}@company.local`,
        ]),
    });
    expect(failed(ran)?.script).toBe('db:seed');
    expect(await keys(w)).toEqual([]);
  }, 600_000);

  it('an owner-inserted sign-in at a seed address is foreign before auth:seed runs', async () => {
    world = await openWorld();
    const w = world;
    const plantedId = randomUUID();
    await startAsDocumented(w, {
      'auth:seed': async () => {
        await w.db!.admin.execute('insert into auth.users (id, email) values ($1, $2)', [
          plantedId,
          'ada@alpha.local',
        ]);
        // Asked before auth:seed runs: no duplicate address or identity-provider
        // behaviour is involved, and only the owner's row exists.
        expect(
          await w.db!.admin.execute('select id from auth.users where id = $1', [plantedId]),
        ).toHaveLength(1);
        expect(await productionSigns(w.db!.admin)).not.toEqual([]);
      },
    });
  }, 600_000);
}

function refusedBetweenRuns(): void {
  it('a local-address sign-in written between documented runs is refused at db:admit', async () => {
    world = await openWorld();
    const w = world;
    expect(failed(await startAsDocumented(w))).toBeUndefined();
    await w.db!.admin.execute('insert into auth.users (id, email) values ($1, $2)', [
      randomUUID(),
      `shared-account.${randomUUID().slice(0, 8)}@company.local`,
    ]);
    const ran = await startAsDocumented(w);
    expect(failed(ran)?.script).toBe('db:admit');
    expect(failed(ran)?.out).toContain('rebuild the local database');
    expect(failed(ran)?.out).not.toContain('@');
  }, 600_000);

  it('an owner-inserted person stays foreign after seeding', async () => {
    world = await openWorld();
    const w = world;
    expect(failed(await startAsDocumented(w))).toBeUndefined();
    const [business] = await w.db!.admin.execute<{ id: string }>(
      "select id from public.businesses where key = 'alpha'",
    );
    await w.db!.admin.execute(
      'insert into public.people (business_id, id, display_name) values ($1, $2, $3)',
      [business!.id, randomUUID(), 'An invented foreign person'],
    );
    expect(await productionSigns(w.db!.admin)).toContain('it holds a person the seed did not make');
  }, 600_000);
}

function admitsTheSeedsOwn(): void {
  it('a fresh documented seed leaves its own agent and external sign-ins admitted', async () => {
    world = await openWorld();
    const ran = await startAsDocumented(world);
    expect(
      failed(ran),
      JSON.stringify(ran.map(({ script, status }) => ({ script, status }))),
    ).toBeUndefined();
    // local-seed creates these itself after admission, through the identity service.
    const rows = await world.db!.admin.execute<{ email: string }>(
      'select email from auth.users order by email',
    );
    expect(rows.map((row) => row.email)).toEqual(
      expect.arrayContaining(
        ['agent@alpha', 'agent@bravo', 'ext@alpha'].map((at) => `${at}.local`),
      ),
    );
    const moduleUrl = new URL('../../scripts/local/synthetic-logins.mjs', import.meta.url);
    const { signInAddresses }: { signInAddresses: () => string[] } = await import(moduleUrl.href);
    expect(rows.map((row) => row.email)).toEqual(signInAddresses().toSorted());
    expect(await productionSigns(world.db!.admin)).toEqual([]);
  }, 600_000);
}

function refusesAReplacedSignInId(): void {
  it('replacing a vouched sign-in id requires new creation provenance', async () => {
    world = await openWorld();
    expect(failed(await startAsDocumented(world))).toBeUndefined();
    await world.db!.admin.execute('update auth.users set id = $1 where email = $2', [
      randomUUID(),
      'ada@alpha.local',
    ]);
    expect(await productionSigns(world.db!.admin)).not.toEqual([]);
  }, 600_000);
}

function refusesAnInterruptedCreate(): void {
  it('a create whose response is lost stays refused on the next seed run', async () => {
    world = await openWorld({ loseFirstCreateResponse: true });
    expect(failed(await startAsDocumented(world))?.script).toBe('auth:seed');
    const retry = failed(await startAsDocumented(world));
    expect(retry?.script).toBe('db:admit');
    expect(retry?.out).toContain('rebuild the local database');
    expect(retry?.out).not.toContain('@');
    expect(retry?.out).not.toMatch(/[0-9a-f]{8}-[0-9a-f-]{27}/u);
  }, 600_000);
}

function refusesAChangedAddress(): void {
  it('changing a vouched sign-in to another seed address requires provenance', async () => {
    world = await openWorld();
    expect(failed(await startAsDocumented(world))).toBeUndefined();
    await world.db!.admin.execute('delete from auth.users where email = $1', ['mia@alpha.local']);
    await world.db!.admin.execute('update auth.users set email = $1 where email = $2', [
      'mia@alpha.local',
      'ada@alpha.local',
    ]);
    expect(await productionSigns(world.db!.admin)).not.toEqual([]);
  }, 600_000);
}

function refusesAnExtraHarnessLogin(): void {
  it('an extra local browser-harness login makes the next seed refuse with recovery text', async () => {
    world = await openWorld();
    expect(failed(await startAsDocumented(world))).toBeUndefined();
    const subject = randomUUID();
    const address = `nd1-${randomUUID()}@alpha.local`;
    await world.db!.admin.execute('insert into auth.users (id, email) values ($1, $2)', [
      subject,
      address,
    ]);
    const refusal = failed(await startAsDocumented(world));
    expect(refusal?.script).toBe('db:admit');
    expect(refusal?.out).toContain('rebuild the local database');
    expect(refusal?.out).not.toContain(subject);
    expect(refusal?.out).not.toContain('@');
  }, 600_000);
}

function refusesAnIdFromAFailedCreate(): void {
  it.each(['person', 'agent'] as const)(
    'an unsuccessful %s create returning an id cannot vouch for it',
    async (kind) => {
      world = await openWorld({ failedCreate: kind });
      await startAsDocumented(world);
      // Finding the user and successfully resetting its password gives no
      // creation authority, even when the failed response carried its ID.
      expect(await productionSigns(world.db!.admin)).not.toEqual([]);
      const refusal = failed(await startAsDocumented(world));
      expect(refusal?.script).toBe('db:admit');
      expect(refusal?.out).toContain('rebuild the local database');
      expect(refusal?.out).not.toContain('@');
      expect(refusal?.out).not.toMatch(/[0-9a-f]{8}-[0-9a-f-]{27}/u);
    },
    600_000,
  );
}
