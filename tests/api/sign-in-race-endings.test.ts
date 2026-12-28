// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: sign-in racing an ending (#2717): an access ending, a session ending, a revoked share or a membership change committed on another connection at each point of the business step either refuses the sign-in or waits until it commits, after which the door refuses the token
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
import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { endProviderSession } from '../../packages/core-records/src/identity/sessions.ts';
import { advisoryLock } from '../../packages/core-records/src/tenancy/database.ts';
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
import { POINTS, racedAt, type Point } from './sign-in-race-points.ts';
import { racePools, useRacePools } from './sign-in-race-pools.ts';

useSignInWorld('signinrace1');
useRacePools();

const LOGOUT = 'POST /logout?scope=local';

/** The bytes every refusal carries: a missing bearer's. */
const refusalText = async (): Promise<string> => {
  const { app, lookup } = racePools();
  return (await post('business', undefined, {}, OWN_PAGES, '', build(lookup, app))).text;
};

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

describe.skipIf(serverUrl === undefined)('sign-in race: sign-in against an ending', () => {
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
});

describe.skipIf(serverUrl === undefined)('sign-in race: sign-in against an ending', () => {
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
