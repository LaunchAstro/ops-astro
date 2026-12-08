// SPDX-License-Identifier: AGPL-3.0-only
//
// #2717 race attacks 1 and 3: sign-in racing an ending committed on another
// connection at each point of the business step. The step reads the login's
// businesses as the sign-in role, then judges and reads the key in the one
// business's own transaction. An ending is committed, on a connection of its
// own, before the lookup, between the lookup and the business transaction,
// inside that transaction after its resolution read, inside it just before
// its key read, and after it commits but before the answer leaves.
//
// The question each case asks: when the ending committed while the sign-in
// had not yet committed, is a key still answered? An ending committed after
// the sign-in committed is ordered after it, so a key may leave; then the door
// must refuse the token's very next call.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { endProviderSession } from '../../packages/core-records/src/identity/sessions.ts';
import { advisoryLock } from '../../packages/core-records/src/tenancy/database.ts';
import type { SignInLookup } from '../../packages/core-records/src/identity/sign-in.ts';
import {
  connect,
  connectAsAdmin,
  type AdminConnection,
  type Database,
  type TransactionQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { serverUrl } from '../acceptance/world.ts';
import { addClient } from '../commands/fixture.ts';
import { insertActor, insertLogin, insertMapping, insertPerson } from '../identity/fixture.ts';
import {
  build,
  doorAdmits,
  ended,
  memberIn,
  OWN_PAGES,
  post,
  seen,
  tokenFor,
  useSignInWorld,
  world,
} from './sign-in-world.ts';

useSignInWorld('signinrace1');

const LOGOUT = 'POST /logout?scope=local';

const POINTS = [
  'before the lookup',
  'between the lookup and the business transaction',
  'inside the business transaction after its resolution read',
  'inside the business transaction before its key read',
  'after the business transaction commits, before the answer',
] as const;
type Point = (typeof POINTS)[number];

/** The API's own pools, so an ending on the world's connections never queues behind it. */
let appPool: Database;
let lookupPool: AdminConnection;

beforeAll(() => {
  if (serverUrl === undefined) return;
  const admin = new URL(process.env['DATABASE_ADMIN_URL'] ?? process.env['DATABASE_URL'] ?? '');
  admin.pathname = `/${world.db.name}`;
  appPool = connect(world.db.appUrl, { max: 4 });
  lookupPool = connectAsAdmin(admin.toString(), { max: 4 });
});

afterAll(async () => {
  await appPool?.close();
  await lookupPool?.close();
});

/** When the ending committed: before the sign-in's business transaction committed, or after it. */
type Committed = 'before the sign-in committed' | 'after the sign-in committed';

interface Raced {
  readonly via: ReturnType<typeof build>;
  /** Waits for the ending and says when it committed. Throws if it never ran or failed. */
  readonly committed: () => Promise<Committed>;
}

/**
 * The real API, its sign-in step stopped once at `point` while `ending`
 * commits on another connection. An ending that waits on the sign-in (a lock
 * it holds) is let wait: after two seconds the sign-in goes on, and the ending
 * is counted as committed after it.
 */
function racedAt(point: Point, ending: () => Promise<void>): Raced {
  let pending: Promise<void> | undefined;
  let finishedInside = false;
  const fire = async (): Promise<void> => {
    if (pending !== undefined) return;
    pending = ending();
    const first = await Promise.race([
      pending.then(() => 'done' as const),
      delay(2000).then(() => 'waiting' as const),
    ]);
    finishedInside = first === 'done' && point !== POINTS[4];
  };
  const lookup: SignInLookup = {
    async transaction(run, options) {
      if (point === POINTS[0]) await fire();
      return await lookupPool.transaction(run, options);
    },
  };
  const stopping = (tx: TransactionQuery): TransactionQuery => ({
    businessId: tx.businessId,
    savepoint: tx.savepoint,
    async query<Row>(text: string, parameters?: readonly unknown[]) {
      if (point === POINTS[3] && text.includes('select key from public.businesses')) await fire();
      const rows = await tx.query<Row>(text, parameters);
      if (point === POINTS[2] && text.includes('to_regclass(')) await fire();
      return rows;
    },
  });
  const database: Database = {
    log: appPool.log,
    close: async () => await Promise.resolve(),
    async withBusiness(businessId, run, options) {
      if (point === POINTS[1]) await fire();
      const result = await appPool.withBusiness(
        businessId,
        async (tx) => await run(stopping(tx)),
        options,
      );
      if (point === POINTS[4]) await fire();
      return result;
    },
  };
  return {
    via: build(lookup, database),
    async committed() {
      if (pending === undefined) throw new Error(`the sign-in never reached "${point}"`);
      await pending;
      return finishedInside ? 'before the sign-in committed' : 'after the sign-in committed';
    },
  };
}

/** The bytes every refusal carries: a missing bearer's. */
const refusalText = async (): Promise<string> =>
  (await post('business', undefined, {}, OWN_PAGES, '', build(lookupPool, appPool))).text;

interface Target {
  readonly subject: string;
  readonly personId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly grantId?: string;
}

/** One sign-in raced at `point` by `ending`, and what must hold for it. */
async function attack(
  point: Point,
  target: Target,
  ending: (target: Target) => Promise<void>,
  label: string,
): Promise<void> {
  const token = await tokenFor(target.subject, target.sessionId);
  const raced = racedAt(point, async () => await ending(target));
  const answer = await post('business', token, {}, OWN_PAGES, '', raced.via);
  const committed = await raced.committed();
  expect(answer.status, `${label}: no 5xx`).toBeLessThan(500);
  if (committed === 'before the sign-in committed') {
    expect(
      answer.body['key'],
      `${label}: the ending committed ${point}, before the sign-in committed, yet a key was answered`,
    ).toBeUndefined();
    expect(answer.text, `${label}: the one refusal`).toBe(await refusalText());
    expect(await ended(target.sessionId), `${label}: the half-made sign-in is ended`).toBe(true);
    expect(seen.filter((each) => each.route === LOGOUT).length).toBeLessThanOrEqual(1);
  } else {
    // Ordered after the sign-in: the key may leave, the door must refuse at once.
    expect(await doorAdmits(token), `${label}: the door still admits a token ended ${point}`).toBe(
      false,
    );
  }
}

async function member(): Promise<Target> {
  const subject = `race-${randomUUID()}`;
  const made = await memberIn('alpha', subject);
  return { subject, ...made, sessionId: randomUUID() };
}

/** A client login of alpha (#2712): no membership, one live party-scoped client read share. */
async function client(): Promise<Target> {
  const subject = `race-client-${randomUUID()}`;
  const clientId = randomUUID();
  await addClient(world.db.app, world.alpha, clientId, world.ada as never);
  const grantId = randomUUID();
  const made = await world.db.app.withBusiness(world.alpha, async (tx) => {
    const personId = await insertPerson(tx, 'race-client-contact');
    const actorId = await insertActor(tx, personId);
    await insertMapping(tx, await insertLogin(tx, subject), personId, world.ada.actorId as string);
    await tx.query(
      `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
                                  collection, action, granted_by_actor_id)
       values ($1, $2, 'person', $3, 'party', $4, 'client', 'read', $5)`,
      [tx.businessId, grantId, personId, clientId, world.ada.actorId],
    );
    return { personId, actorId };
  });
  return { subject, ...made, sessionId: randomUUID(), grantId };
}

/** `text` on the owner connection, with alpha's audit chain held as a command holds it. */
async function asAWrite(text: string, values: readonly unknown[]): Promise<void> {
  await world.db.admin.transaction(async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      world.alpha.toLowerCase(),
    ]);
    await execute(text, values);
  });
}

const ENDINGS: Readonly<Record<string, (target: Target) => Promise<void>>> = {
  'access.end (membership, actor and access ending in one act)': async (target) => {
    const result = await executeCommand(world.db.app, world.alpha, world.ada.presented, 'api', {
      command: 'access.end',
      operationId: randomUUID(),
      holderId: target.personId,
    });
    if (isCommandRefusal(result)) throw new Error(`access.end refused: ${JSON.stringify(result)}`);
  },
  // A write straight to a table, holding the business's audit chain as every command does at
  // commit (`envelope.ts`) and every ending does (`holdEnding`).
  'membership ended': async (target) => {
    await asAWrite(
      `update public.memberships set active = false, ended_at = now()
        where business_id = $1 and person_id = $2`,
      [world.alpha, target.personId],
    );
  },
  'actor deactivated': async (target) => {
    await asAWrite(
      `update public.actors set active = false, deactivated_at = now()
        where business_id = $1 and id = $2`,
      [world.alpha, target.actorId],
    );
  },
  'session ended (endProviderSession under its key)': async (target) => {
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await endProviderSession(tx, target.sessionId);
    });
  },
};

describe.skipIf(serverUrl === undefined)('#2717 race: sign-in against an ending', () => {
  it('control: the raced harness with an ending that changes nothing answers the key at every point', async () => {
    for (const point of POINTS) {
      // oxlint-disable-next-line no-await-in-loop
      const target = await member();
      const raced = racedAt(point, async () => await Promise.resolve());
      // oxlint-disable-next-line no-await-in-loop
      const answer = await post(
        'business',
        // oxlint-disable-next-line no-await-in-loop
        await tokenFor(target.subject, target.sessionId),
        {},
        OWN_PAGES,
        '',
        raced.via,
      );
      expect(answer.body, point).toEqual({ answer: 'business', key: 'alpha' });
      // oxlint-disable-next-line no-await-in-loop
      await raced.committed();
    }
  });

  for (const [label, ending] of Object.entries(ENDINGS)) {
    for (const point of POINTS) {
      it(`1. ${label}, committed ${point}: no key for a subject refused before the sign-in commits`, async () => {
        await attack(point, await member(), ending, label);
      });
    }
  }

  for (const point of POINTS) {
    it(`3. a client login's share revoked, committed ${point}: no key for a client refused before the sign-in commits`, async () => {
      await attack(
        point,
        await client(),
        async (target) => {
          await world.db.app.withBusiness(world.alpha, async (tx) => {
            await advisoryLock(tx, tx.businessId.toLowerCase());
            await tx.query(
              'update public.grants set revoked_at = now() where business_id = $1 and id = $2',
              [tx.businessId, target.grantId],
            );
          });
        },
        'share revoked',
      );
    });
  }

  for (const point of POINTS) {
    it(`3. a client login made a member in place, committed ${point}: admitted before and after, so admitted, and its session not ended`, async () => {
      const target = await client();
      const token = await tokenFor(target.subject, target.sessionId);
      const raced = racedAt(point, async () => {
        await world.db.app.withBusiness(world.alpha, async (tx) => {
          await advisoryLock(tx, tx.businessId.toLowerCase());
          await tx.query(
            `insert into public.memberships (business_id, id, person_id, role_key, active)
             values ($1, $2, $3, 'member', true)`,
            [tx.businessId, randomUUID(), target.personId],
          );
          await tx.query(
            `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind,
                                        scope_id, collection, action, granted_by_actor_id)
             values ($1, $2, 'person', $3, 'business', null, 'task', 'read', $4)`,
            [tx.businessId, randomUUID(), target.personId, world.ada.actorId],
          );
        });
      });
      const answer = await post('business', token, {}, OWN_PAGES, '', raced.via);
      await raced.committed();
      expect(answer.status).toBeLessThan(500);
      expect(
        { answer: answer.body, sessionEnded: await ended(target.sessionId) },
        `promoted ${point}: admitted as a client before and as a member after, yet refused and its session ended`,
      ).toEqual({ answer: { answer: 'business', key: 'alpha' }, sessionEnded: false });
    });
  }
});
