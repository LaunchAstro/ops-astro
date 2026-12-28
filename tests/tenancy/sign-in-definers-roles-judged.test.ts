// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: proof 6 of the sign-in definers judges each cluster role as it stands at its call: a dotted name is called as itself, a role gone or a superuser by then is left out and named, and a lasting role the function runs for is still reported
//
// #2717: how sign-in-definers.test.ts's proof 6 judges the cluster's roles
// (sign-in-definers-roles.ts), each case forced rather than raced. The Gate
// saw proof 6 fail on `own_1f6f531f.usdkcgkyfveurabhzxlg`, a role
// production-bootstrap.test.ts makes and drops while other files run: a role
// listed, then called by a name with a dot, gone or a superuser by the call.
// None of these cases grants anything, so a parallel proof 6 judges the roles
// made here as it judges any other.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { serverUrl } from '../acceptance/world.ts';
import { judge } from './sign-in-definers-roles.ts';

const SIGN_IN_CALL = `select * from ops.sign_in_businesses('supabase', 'x')`;
const suffix = (): string => randomUUID().replaceAll('-', '').slice(0, 10);

let db: FreshDatabase;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createFreshDatabase({ part: 'signin_judged' });
}, 60_000);
afterAll(async () => {
  await db?.drop();
});

describe.skipIf(serverUrl === undefined)('proof 6 judges each listed role as it stands', () => {
  it('a plain role named with a dot, as production-bootstrap names its own, is called by that name and denied', async () => {
    const role = `judged_${suffix()}.usdkcgkyfveurabhzxlg`;
    await db.admin.execute(`create role "${role}" nologin`);
    try {
      expect(await judge(db.admin, [role], SIGN_IN_CALL)).toEqual({ undenied: [], skipped: [] });
    } finally {
      await db.admin.execute(`drop role "${role}"`);
    }
  });

  it('a role listed and then dropped before its call is left out as gone', async () => {
    const role = `judged_gone_${suffix()}`;
    await db.admin.execute(`create role "${role}" nologin`);
    await db.admin.execute(`drop role "${role}"`);
    expect(await judge(db.admin, [role], SIGN_IN_CALL)).toEqual({
      undenied: [],
      skipped: [`${role}: gone`],
    });
  });

  it('a role that is a superuser when called is left out as a superuser', async () => {
    const [row] = await db.admin.execute<{ readonly me: string }>('select current_user as me');
    const superuser = row?.me ?? '';
    expect(await judge(db.admin, [superuser], SIGN_IN_CALL)).toEqual({
      undenied: [],
      skipped: [`${superuser}: superuser`],
    });
  });

  it('a lasting role the function runs for is still reported, so nothing real is left out', async () => {
    expect(await judge(db.admin, ['ops_astro_sign_in'], SIGN_IN_CALL)).toEqual({
      undenied: ['ops_astro_sign_in: ran'],
      skipped: [],
    });
  });
});
