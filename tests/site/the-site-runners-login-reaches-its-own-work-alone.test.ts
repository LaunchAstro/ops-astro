// SPDX-License-Identifier: AGPL-3.0-only
//
// The site runner's login (#1966): a member of `ops_astro_site_runner` alone,
// held to the businesses it serves. Its own path is proved by the site suites,
// which all run on it (`c80-register-world.ts`); here is what it is refused:
// another business whatever it names, what a statement of its own never asks,
// a decision, another command's answer, and any part of its own limits.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { approved, entries, lease, runnerDb, serverUrl, w } from './c80-register-world.ts';
import { runnerOn, useRunnerWorld, world } from './site-runner-world.ts';

useRunnerWorld();

type Row = Readonly<Record<string, unknown>>;

/** One statement on the runner's login, in a transaction that names `business`. */
const asRunner = async (
  text: string,
  parameters: readonly unknown[] = [],
  business: string = w.world.business,
): Promise<readonly Row[]> =>
  await runnerDb().withBusiness(
    business as never,
    async (tx) => await tx.query<Row>(text, parameters),
  );

/** The code PostgreSQL refuses `text` with, or `none` when it ran. */
const refusal = async (
  text: string,
  parameters: readonly unknown[] = [],
  business?: string,
): Promise<string> =>
  await asRunner(text, parameters, business).then(
    () => 'none',
    (error: unknown) => String((error as { readonly code?: unknown }).code),
  );

const REFUSED = '42501';
const count = async (text: string, parameters: readonly unknown[] = []): Promise<number> =>
  Number((await w.world.db.admin.execute<{ readonly n: number }>(text, parameters))[0]?.n);

describe.skipIf(serverUrl === undefined)('the site runner’s login', () => {
  it('is a member of its one role, which is a member of nothing', async () => {
    const rows = await w.world.db.admin.execute<{ readonly member: string; readonly of: string }>(
      `select m.member::regrole::text as member, m.roleid::regrole::text as of
         from pg_auth_members m
        where m.member in ((select oid from pg_roles where rolname = $1),
                           'ops_astro_site_runner'::regrole)`,
      [`${w.world.db.name}_runner`],
    );
    expect(rows.map((row) => row.of)).toStrictEqual(['ops_astro_site_runner']);
    expect(await refusal('set local role ops_astro_app')).toBe(REFUSED);
  });

  it('publishes an approved correction once and records it', async () => {
    const id = await approved();
    expect(await runnerOn(id, world()).runner.pass()).toEqual([
      { correctionId: id, outcome: 'live' },
    ]);
    expect(await entries(id)).toHaveLength(1);
  });

  it('sees nothing of a business it does not serve, and writes nothing there', async () => {
    for (const table of ['records', 'actors', 'grants', 'memberships']) {
      // oxlint-disable-next-line no-await-in-loop -- one table at a time
      const [held, seen] = await Promise.all([
        count(`select count(*)::int as n from public.${table} where business_id = $1`, [w.beta]),
        asRunner(`select business_id from public.${table}`, [], w.beta),
      ]);
      expect(held, `${table} holds rows of the other business`).toBeGreaterThan(0);
      expect(seen, table).toStrictEqual([]);
    }
    expect(
      await refusal(
        `insert into public.operations
           (business_id, id, operation_id, command, actor_id, payload_digest, outcome, result)
         values ($1, $2, 'made-up', 'site.publish', $3, 'made-up', 'applied', '{}')`,
        [w.beta, randomUUID(), lease.holder],
        w.beta,
      ),
    ).toBe(REFUSED);
  });

  it('serves nobody once its business is taken off the list, and sees it again once it is back', async () => {
    const seen = async (): Promise<number> =>
      (await asRunner('select id from public.leases where id = $1', [lease.leaseId])).length;
    expect(await seen()).toBe(1);
    await w.world.db.admin.execute('delete from ops.site_runner_businesses');
    try {
      expect(await seen()).toBe(0);
    } finally {
      await w.world.db.admin.execute(
        'insert into ops.site_runner_businesses (business_id) values ($1)',
        [w.world.business],
      );
    }
    expect(await seen()).toBe(1);
  });

  it.each([
    ['a record’s data', 'select data from public.records'],
    ['a delegation’s credential digest', 'select credential_hash from public.delegations'],
    ['a person', 'select id from public.people'],
    ['a login', 'select id from public.logins'],
    ['the audit', 'select id from public.audit_events'],
    ['a business’s settings', 'select key from public.business_settings'],
    ['who a business is', 'select id from public.businesses'],
    ['a comment’s place on a page', 'select anchor from public.review_pin_carries'],
    ['the list it is held to', 'select business_id from ops.site_runner_businesses'],
    ['a longer list', 'insert into ops.site_runner_businesses select gen_random_uuid()'],
    ['a new correction', 'insert into public.live_corrections default values'],
    ['a deletion', 'delete from public.live_corrections'],
    ['a grant’s end', 'update public.grants set expires_at = null'],
    ['a lease’s life', "update public.leases set expires_at = now() + interval '1 day'"],
    ['a delegation’s return', 'update public.delegations set revoked_at = null'],
    ['another site', "update public.party_sites set repository = 'made-up/other'"],
  ])('is refused %s', async (_what, text) => {
    expect(await refusal(text)).toBe(REFUSED);
  });

  it('cannot say who decided a correction, or move one to approved', async () => {
    const asked = await w.request(w.ava, { taskId: lease.taskId });
    const id = String((asked as { readonly detail: Row }).detail['correctionId']);
    const before = await w.stateOf(id);
    expect(
      await refusal('update public.live_corrections set decided_by_person_id = $2 where id = $1', [
        id,
        w.ben.personId,
      ]),
    ).toBe(REFUSED);
    expect(
      await refusal(`update public.live_corrections set state = 'approved' where id = $1`, [id]),
    ).not.toBe('none');
    expect(await w.stateOf(id)).toBe(before);
  });

  it('reads and writes no command of the register but its own', async () => {
    expect(
      await count(
        `select count(*)::int as n from public.operations where command <> 'site.publish'`,
      ),
    ).toBeGreaterThan(0);
    expect(
      await asRunner(`select id from public.operations where command <> 'site.publish'`),
    ).toStrictEqual([]);
    expect(
      await refusal(
        `insert into public.operations
           (business_id, id, operation_id, command, actor_id, payload_digest, outcome, result)
         values ($1, $2, 'made-up', 'task.update', $3, 'made-up', 'applied', '{}')`,
        [w.world.business, randomUUID(), lease.holder],
      ),
    ).toBe(REFUSED);
  });

  it('cannot move a row it may lock to another business', async () => {
    // Three of the five have a guard of their own that answers before the policy does.
    const answers: Record<string, string> = {};
    for (const table of ['leases', 'grants', 'delegations', 'party_sites', 'party_site_pages']) {
      // oxlint-disable-next-line no-await-in-loop -- one table at a time
      answers[table] = await refusal(`update public.${table} set business_id = $1`, [w.beta]);
    }
    expect(answers).toStrictEqual({
      leases: REFUSED,
      grants: REFUSED,
      delegations: '23514',
      party_sites: 'P0001',
      party_site_pages: 'P0001',
    });
  });
});
