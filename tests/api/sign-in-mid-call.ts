// SPDX-License-Identifier: AGPL-3.0-only
//
// What sign-in-mid-call.test.ts stages (#2717): a client login whose one share
// lapses, the business's chain held by another connection as a write holds it
// at commit, and the sign-in's business transaction watched as it starts and
// asks for that chain.

import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  connectAsAdmin,
  type AdminConnection,
  type Database,
} from '../../packages/core-records/src/tenancy/database.ts';
import { personPath } from '../acceptance/world.ts';
import { addClient } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { api, build, endingsBackdated, OWN_PAGES, post, tokenFor, world } from './sign-in-world.ts';
import { asOwner } from '../support/as-owner.ts';

/** A promise's resolver until the promise is made. */
const waitsForNothing = (): void => {};

/** A promise and the call that settles it. */
export function opening(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = waitsForNothing;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** A client login of alpha whose one party-scoped share lapses `seconds` from now. */
export async function clientWithShareLapsing(seconds: number): Promise<string> {
  const subject = `lapsing-${randomUUID()}`;
  const clientId = randomUUID();
  await addClient(world.db.app, world.alpha, clientId, world.ada as never);
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    const personId = await insertPerson(tx, 'client-contact');
    await insertActor(tx, personId);
    await insertMapping(tx, await insertLogin(tx, subject), personId, world.ada.actorId as string);
    await asOwner(
      tx,
      `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
                                  collection, action, granted_by_actor_id, expires_at)
       values ($1, $2, 'person', $3, 'party', $4, 'client', 'read', $5,
               clock_timestamp() + make_interval(secs => $6))`,
      [tx.businessId, randomUUID(), personId, clientId, world.ada.actorId, seconds],
    );
  });
  return subject;
}

/** Opens nothing: no business transaction waits to start. */
const STARTS_AT_ONCE = { entered: waitsForNothing, open: Promise.resolve() };

/** When a business transaction may start: `entered` as it asks, then `open` settled. */
export interface Start {
  readonly entered: () => void;
  readonly open: Promise<void>;
}

/**
 * The world's database, with `reached` called when the sign-in asks for the
 * business's chain. A business transaction calls `start.entered`, then begins
 * only once `start.open` settles.
 */
function watchingTheChain(reached: () => void, start: Start = STARTS_AT_ONCE): Database {
  return new Proxy(world.db.app, {
    get(target, property) {
      if (property !== 'withBusiness') {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      }
      return async (...[id, run, options]: Parameters<Database['withBusiness']>) => {
        start.entered();
        await start.open;
        return await target.withBusiness(
          id,
          async (tx) =>
            await run({
              ...tx,
              query: async (text: string, values?: readonly unknown[]) => {
                if (text.includes('pg_advisory_xact_lock_shared')) reached();
                return await tx.query(text, values as unknown[]);
              },
            } as typeof tx),
          options,
        );
      };
    },
  });
}

/** POST business with `token` through the watched database; `atTheChain` once it asks for the chain. */
export function postWatched(
  token: string,
  start?: Start,
): { readonly pending: ReturnType<typeof post>; readonly atTheChain: Promise<void> } {
  const chain = opening();
  const pending = post(
    'business',
    token,
    {},
    OWN_PAGES,
    '',
    build(world.db.admin, watchingTheChain(chain.resolve, start)),
  );
  return { pending, atTheChain: chain.promise };
}

/** An owner connection of the world's database, to hold the chain from. */
export function chainBlocker(source: string): AdminConnection {
  // As every harness finds its server: the isolation run gives DATABASE_URL alone (#3761).
  const url = new URL(databaseUrlFromEnvironment() ?? '');
  url.pathname = `/${world.db.name}`;
  return connectAsAdmin(url.toString(), { source });
}

/** A write in alpha holding the business's chain until `release`, as every command does at commit. */
export async function holdingTheChain(blocker: AdminConnection): Promise<{
  readonly release: () => void;
  readonly held: Promise<void>;
}> {
  const released = opening();
  const locked = opening();
  const held = blocker.transaction(async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      world.alpha.toLowerCase(),
    ]);
    locked.resolve();
    await released.promise;
  });
  await locked.promise;
  return { release: released.resolve, held };
}

/** The subject's factor, enrolled and verified through the API, as the person does it. */
export async function verifyFactorOf(subject: string): Promise<void> {
  const token = await tokenFor(subject);
  for (const step of ['enrol', 'verify'] as const) {
    // oxlint-disable-next-line no-await-in-loop -- enrol, then verify
    const response = await api.fetch(
      new Request(`http://api.test${personPath('alpha', `/account/factor/${step}`)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(step === 'enrol' ? {} : { code: '123456' }),
      }),
    );
    expect(response.status, `factor ${step}`).toBe(200);
  }
  // The factor change ends the sessions it was made in; later tokens are new ones.
  await endingsBackdated(subject);
}

/** How long until the subject's one share lapses, by the database's clock, in ms. */
export async function untilLapse(subject: string): Promise<number> {
  const [row] = await world.db.admin.execute<{ readonly ms: number }>(
    `select extract(epoch from g.expires_at - clock_timestamp()) * 1000 as ms
       from public.grants g
       join public.person_logins m on m.person_id = g.subject_id
       join public.logins l on l.id = m.login_id
      where l.subject = $1`,
    [subject],
  );
  return Number(row?.ms);
}
