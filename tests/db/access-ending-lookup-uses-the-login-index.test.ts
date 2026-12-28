// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the real access-ending lookup uses the business and login index with thousands of retained endings in two businesses, and another business's ending is absent here

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { endedHere } from '../../packages/core-records/src/identity/access-ended.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { insertActor, insertBusiness, insertLogin, insertPerson } from '../identity/fixture.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';

async function seed(db: FreshDatabase, businessId: string): Promise<string> {
  return await db.app.withBusiness(businessId, async (tx) => {
    const person = await insertPerson(tx, 'Index fixture');
    const actor = await insertActor(tx, person);
    await tx.query(
      `with noise as (
         insert into public.logins (business_id, id, provider, subject)
         select $1, gen_random_uuid(), 'supabase', 'index-noise-' || n
           from generate_series(1, 3000) n
         returning id
       )
       insert into public.access_endings
         (business_id, person_id, login_id, ended_by_actor_id,
          sessions_ended_at, login_deactivated_at)
       select $1, $2, id, $3, now(), now() from noise`,
      [businessId, person, actor],
    );
    const login = await insertLogin(tx, 'index-target');
    await tx.query(
      `insert into public.access_endings
         (business_id, person_id, login_id, ended_by_actor_id,
          sessions_ended_at, login_deactivated_at)
       values ($1, $2, $3, $4, now(), now())`,
      [businessId, person, login, actor],
    );
    return login;
  });
}

async function lookup(db: FreshDatabase, businessId: string, loginId: string) {
  return await db.app.withBusiness(businessId, async (tx) => {
    const plans: unknown[] = [];
    const planned: TenantQuery = {
      businessId: tx.businessId,
      async query<Row>(text: string, parameters?: readonly unknown[]) {
        plans.push(...(await tx.query(`explain (format json) ${text}`, parameters)));
        return await tx.query<Row>(text, parameters);
      },
    };
    return { ended: await endedHere(planned, loginId), plan: JSON.stringify(plans) };
  });
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)('the access-ending lookup', () => {
  let db: FreshDatabase;
  let alpha: string;
  let beta: string;
  let alphaLogin: string;
  let betaLogin: string;

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'ending_lookup_index' });
    alpha = await insertBusiness(db.app, 'alpha');
    beta = await insertBusiness(db.app, 'beta');
    alphaLogin = await seed(db, alpha);
    betaLogin = await seed(db, beta);
    await db.admin.execute('analyze public.access_endings');
  }, 180_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('uses the business and login index for both present and absent endings', async () => {
    const present = await lookup(db, alpha, alphaLogin);
    const absent = await lookup(db, alpha, randomUUID());
    const elsewhere = await lookup(db, alpha, betaLogin);
    const inBeta = await lookup(db, beta, betaLogin);

    expect([present.ended, absent.ended, elsewhere.ended, inBeta.ended]).toEqual([
      true,
      false,
      false,
      true,
    ]);
    for (const { plan } of [present, absent, elsewhere, inBeta]) {
      expect(plan).toContain('"Index Name":"access_endings_login"');
      expect(plan).not.toContain('"Node Type":"Seq Scan"');
      expect(plan).toContain('business_id');
      expect(plan).toContain('login_id');
    }
  });
});
