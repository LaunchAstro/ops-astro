// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A non-superuser schema owner can apply the migration while historical notes and decisions remain unchanged.
/* oxlint-disable max-lines-per-function -- each database workflow keeps its setup, assertions and cleanup together */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';
import { codeOf, detailOf } from '../commands/agent-fixture.ts';
import { c35xWorld, openedOf, type C35XWorld } from './c35-x-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const migrations = readMigrations('migrations');
const upgrade = migrations.find((m) => m.version === '20261214070700_review_agent_evidence');
const oldFunction = migrations
  .find((m) => m.version.startsWith('20261115113000_'))
  ?.statements.find((s) =>
    s.includes('create or replace function public.review_decisions_decider_and_mark()'),
  );
let w: C35XWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await c35xWorld('reviewupgrade');
}, 120_000);
afterAll(async () => {
  if (w !== undefined) await w.world.drop();
});

describe.skipIf(serverUrl === undefined)('the agent evidence migration', () => {
  it('runs as a non-superuser owner and preserves existing person notes and approved decisions', async () => {
    expect(upgrade?.statements.length).toBeGreaterThan(0);
    expect(oldFunction).toBeDefined();
    expect(codeOf(await w.setMode(w.beta, w.eve, true))).toBe('not-a-refusal');
    const opened = openedOf(detailOf(await w.open(w.eve, { taskId: w.betaTask }, w.beta)));
    expect(codeOf(await w.astra(w.eve, opened, 'approve', w.beta))).toBe('not-a-refusal');
    const role = `review_migrator_${randomUUID().slice(0, 8)}`;
    await expect(
      w.world.db.admin.transaction(async (execute) => {
        // Reconstruct the preceding schema inside a rolled-back transaction, retaining its rows.
        await execute(
          'drop trigger review_astra_reviews_provenance on public.review_astra_reviews',
        );
        await execute('drop function public.review_astra_reviews_provenance()');
        await execute(
          'alter table public.review_astra_reviews drop column lease_id, drop column lease_fence, drop column delegation_id',
        );
        await execute(oldFunction!);
        await execute("select set_config('app.business_id', $1, true)", [w.beta]);
        await execute(
          `insert into public.review_decisions
        (business_id,id,review_id,revision_id,digest,response,author_person_id,
         decided_by_actor_id,decided_by_person_id,single_operator_self_approval)
        values ($1,$2,$3,$4,$5,'approve',$6,$7,$6,true)`,
          [
            w.beta,
            randomUUID(),
            opened.reviewId,
            opened.revisionId,
            opened.digest,
            w.eve.personId,
            w.eve.actorId,
          ],
        );
        const before = await execute(
          'select to_jsonb(d) as row from public.review_decisions d where business_id = $1',
          [w.beta],
        );
        const notes = await execute(
          'select to_jsonb(r) as row from public.review_astra_reviews r where business_id = $1',
          [w.beta],
        );
        await execute(`create role ${role} nologin nosuperuser nobypassrls`);
        await execute(`grant usage, create on schema public to ${role}`);
        await execute(`grant ops_astro_app to ${role}`);
        await execute(`alter table public.review_astra_reviews owner to ${role}`);
        await execute(`alter function public.review_decisions_decider_and_mark() owner to ${role}`);
        await execute(`grant references on public.leases, public.delegations to ${role}`);
        await execute(`set local role ${role}`);
        expect(
          await execute('select rolsuper, rolbypassrls from pg_roles where rolname = current_user'),
        ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
        for (const statement of upgrade!.statements) {
          // oxlint-disable-next-line no-await-in-loop -- apply the migration in order
          await execute(statement);
        }
        await execute('reset role');
        expect(
          await execute(
            'select to_jsonb(d) as row from public.review_decisions d where business_id = $1',
            [w.beta],
          ),
        ).toEqual(before);
        expect(
          await execute(
            "select to_jsonb(r) - 'lease_id' - 'lease_fence' - 'delegation_id' as row from public.review_astra_reviews r where business_id = $1",
            [w.beta],
          ),
        ).toEqual(notes);
        expect(
          await execute(
            'select lease_id, lease_fence, delegation_id from public.review_astra_reviews where business_id = $1',
            [w.beta],
          ),
        ).toEqual([{ lease_id: null, lease_fence: null, delegation_id: null }]);
        throw new Error('migration proof rolled back');
      }),
    ).rejects.toThrow('migration proof rolled back');
  }, 30_000);
});
