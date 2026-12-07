// SPDX-License-Identifier: AGPL-3.0-only
//
// #2656: the live updates' eight security definer functions
// (20261207100000_live_realtime_publish, #1277) at the full schema, on a
// database standing where a hosted project stands. The suite's own world is
// plain Postgres, where the migration grants nothing and the API roles do not
// exist; here the Realtime shim, an `anon` role and the API roles' default
// execute on new functions (as a hosted project grants it, the reason the
// migration revokes by name) are in place before every migration runs.
//
// Every one of the eight is called as anon, as authenticated holding a live
// token, and as each of the suite's restricted callers. Only
// `ops_live_may_receive(text)` runs, and only for authenticated; nothing is
// sent. The receive check is then asked, as authenticated, for every scope a
// caller must not hear (`restricted-calls-live-receive.ts`).
//
// Registered through `tests/tenancy/restricted-calls.test.ts`, after its own cases.

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../packages/core-records/src/tenancy/migrate.ts';
import { createEmptyDatabase, databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { liveWorld, minted, topicOf } from '../api/live-publish-world.ts';
import { describeOutcome } from './restricted-calls-cases.ts';
import { catalogueFunctions, type CatalogueFunction } from './restricted-calls-catalogue.ts';
import {
  fingerprint,
  openCallers,
  tally,
  type CallerName,
  type Callers,
} from './restricted-calls-callers.ts';
import { describeLiveReceive, runAs, type HostedLive } from './restricted-calls-live-receive.ts';

const SHIM = readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8');

/**
 * As a hosted project has them: `anon` beside the shim's `authenticated`, made
 * where absent and able to log in like the shim's, so the cluster's role
 * census classes it an outsider; and execute on every new function in
 * `public` for both, which is what the migration's revoke by name answers.
 */
const HOSTED_ROLES = `
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon login;
  end if;
exception
  when duplicate_object or unique_violation then null;
end;
$$;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
`;

/** The eight, each with why it is a definer, what fires it and its pinned path. */
export const LIVE_DEFINERS: readonly {
  readonly signature: string;
  readonly reason: string;
  readonly firedBy: readonly string[];
  readonly path: string;
}[] = [
  {
    signature: 'live_access_emit()',
    reason: "a row someone's access is read from changed: that person mints again",
    firedBy: [
      'public.access_endings insert delete update',
      'public.actor_logins insert delete update',
      'public.actors insert delete update',
      'public.delegations insert delete update',
      'public.ended_sessions insert',
      'public.grants insert delete update',
      'public.memberships insert delete update',
      'public.person_logins insert delete update',
    ],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_changes_emit()',
    reason: "a task's scopes, or a conversation's topic, told at commit",
    firedBy: ['public.live_changes insert update'],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_conversation_joined()',
    reason: 'a person made a member of a conversation, told at commit',
    firedBy: ['public.team_conversation_members insert', 'public.team_conversation_members update'],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_inbox_emit()',
    reason: 'an inbox moving, to each recipient once',
    firedBy: ['public.inbox_items insert', 'public.inbox_items update'],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_scope_left()',
    reason: 'a task leaving a client or a map: those readers re-read',
    firedBy: ['public.records update'],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'live_settings_emit()',
    reason: 'the priority stages moved',
    firedBy: ['public.business_settings update'],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'ops_live_emit(text,text)',
    reason: 'the one sender the triggers call; no signed-in role may publish',
    firedBy: [],
    path: 'search_path=pg_catalog, public',
  },
  {
    signature: 'ops_live_may_receive(text)',
    reason: "the receive policy's check: a live token's own listed topics only",
    firedBy: [],
    path: 'search_path=pg_catalog',
  },
];

/** The suite's restricted callers, then the two a hosted project's API serves. */
const CALLERS: readonly (CallerName | 'anon' | 'authenticated')[] = [
  'login in the wrapper, own tenant',
  'login in the wrapper, other tenant',
  'login outside the wrapper',
  'application group outside the wrapper',
  'outsider in the wrapper',
  'outsider outside the wrapper',
  'worker',
  'anon',
  'authenticated',
];

/** The policies on `realtime.messages`, each with whether it names the receive check, read or write. */
const POLICIES = `select policyname as name, array_to_string(roles, ',') as roles, cmd,
                        coalesce(qual, '') || ' ' || coalesce(with_check, '') like '%ops_live_may_receive%' as live
                   from pg_policies where schemaname = 'realtime' and tablename = 'messages'
                  order by 1`;

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one hosted world's cases
export function describeLiveDefiners(): void {
  // eslint-disable-next-line max-lines-per-function -- one hosted world's cases
  describe.skipIf(serverUrl === undefined)(
    "#2656: the live updates' eight definers, hosted",
    () => {
      const hosted: { world?: HostedLive } = {};
      let callers: Callers;
      let functions: readonly CatalogueFunction[];
      const executed: string[] = [];
      const world = (): HostedLive => {
        if (hosted.world === undefined) throw new Error('no hosted world');
        return hosted.world;
      };

      beforeAll(async () => {
        const db = await createEmptyDatabase({ part: 'rc_live' });
        try {
          await db.admin.transaction(async (execute) => {
            await execute(SHIM);
            await execute(HOSTED_ROLES);
          });
          await migrate(db.admin, 'migrations');
          const alpha = await liveWorld(db.app, 'alpha');
          const beta = await liveWorld(db.app, 'beta');
          const gamma = await liveWorld(db.app, 'gamma');
          const ada = minted(
            alpha.id,
            [
              topicOf(alpha.id, 'board'),
              topicOf(alpha.id, 'party', alpha.clients[0]),
              topicOf(alpha.id, 'person', alpha.ada.person),
            ],
            { sub: alpha.ada.login },
          );
          hosted.world = { db, alpha, beta, gamma, ada };
        } catch (error) {
          await db.drop();
          throw error;
        }
        callers = openCallers(world().db, { own: world().alpha.id, other: world().beta.id });
        functions = await catalogueFunctions(world().db.admin);
      }, 240_000);

      afterAll(async () => {
        tally('0020 live hosted', executed);
        await callers?.close();
        await hosted.world?.db.drop();
      });

      it('holds the eight as definers, each fired as named and its search path pinned', () => {
        const found = LIVE_DEFINERS.map(({ signature }) => {
          const fn = functions.find((each) => each.signature === signature);
          return {
            signature,
            definer: fn?.definer,
            firedBy: (fn?.firedBy ?? []).map((one) => `${one.table} ${one.events}`).toSorted(),
            config: fn?.config,
          };
        });
        expect(found).toStrictEqual(
          LIVE_DEFINERS.map(({ signature, firedBy, path }) => ({
            signature,
            definer: true,
            firedBy: firedBy.toSorted(),
            config: [path],
          })),
        );
      });

      it('grants execute on the eight to authenticated for the receive check alone, past the hosted default', async () => {
        const { db } = world();
        await db.admin.execute(
          'create function public.rc_live_control() returns int language sql as $$ select 1 $$',
        );
        try {
          const rows = await db.admin.execute<{ fn: string; role: string; may: boolean }>(
            `select f.fn, r.role, has_function_privilege(r.role, f.fn, 'execute') as may
             from unnest($1::text[]) as f(fn), unnest(array['anon', 'authenticated']) as r(role)
            order by 1, 2`,
            [
              [
                ...LIVE_DEFINERS.map((one) => `public.${one.signature}`),
                'public.rc_live_control()',
              ],
            ],
          );
          const may = rows.filter((row) => row.may).map((row) => `${row.fn} ${row.role}`);
          // The control, made after the migrations, shows the hosted default is live here.
          expect(may).toStrictEqual([
            'public.ops_live_may_receive(text) authenticated',
            'public.rc_live_control() anon',
            'public.rc_live_control() authenticated',
          ]);
        } finally {
          await db.admin.execute('drop function public.rc_live_control()');
        }
      });

      it('lets only authenticated hear through the receive policy, and no policy there serves anon', async () => {
        const policies = await world().db.admin.execute<{
          name: string;
          roles: string;
          cmd: string;
          live: boolean;
        }>(POLICIES);
        expect(policies.filter((one) => one.live)).toStrictEqual([
          { name: 'ops_live_receive', roles: 'authenticated', cmd: 'SELECT', live: true },
        ]);
        expect(
          policies.filter((one) =>
            one.roles.split(',').some((role) => role === 'anon' || role === 'public'),
          ),
        ).toStrictEqual([]);
      });

      // Sol S2658-1: a policy naming the check in its write condition counts too.
      it('reads a policy that names the receive check in its write condition', async () => {
        const seen = await world()
          .db.admin.transaction(async (execute) => {
            await execute(`create policy planted_live_insert on realtime.messages for insert
                             to authenticated with check (public.ops_live_may_receive(topic))`);
            const rows = await execute<{ name: string; live: boolean }>(POLICIES);
            throw Object.assign(new Error('planted'), { rows });
          })
          .catch(
            (error: { rows?: readonly { name: string; live: boolean }[] }) => error.rows ?? [],
          );
        expect(seen.filter((one) => one.live).map((one) => one.name)).toStrictEqual([
          'ops_live_receive',
          'planted_live_insert',
        ]);
      });

      it('calls each of the eight as every caller: only the receive check runs, for authenticated, and nothing is sent', async () => {
        const { db, alpha, beta, ada } = world();
        const wrong: string[] = [];
        const call = (signature: string): string =>
          signature === 'ops_live_emit(text,text)'
            ? `select public.ops_live_emit('${topicOf(beta.id, 'board')}', 'changed')`
            : signature === 'ops_live_may_receive(text)'
              ? `select public.ops_live_may_receive('${topicOf(alpha.id, 'board')}')`
              : `select public.${signature}`;
        for (const { signature } of LIVE_DEFINERS) {
          for (const caller of CALLERS) {
            // oxlint-disable-next-line no-await-in-loop -- one call at a time, each against the state the last left
            const before = await fingerprint(db.admin, 'realtime.messages');
            const outcome =
              caller === 'anon' || caller === 'authenticated'
                ? // oxlint-disable-next-line no-await-in-loop
                  (await runAs(db, caller, ada, call(signature))).outcome
                : // oxlint-disable-next-line no-await-in-loop
                  await callers.call(caller, call(signature));
            // oxlint-disable-next-line no-await-in-loop
            const after = await fingerprint(db.admin, 'realtime.messages');
            const expected =
              signature === 'ops_live_may_receive(text)' && caller === 'authenticated'
                ? 'rows 1'
                : 'denied';
            const line = `${signature}\tcall hosted\t${caller}\t${describeOutcome(outcome)}`;
            executed.push(line);
            if (describeOutcome(outcome) !== expected) wrong.push(`${line}\texpected ${expected}`);
            if (before !== after) wrong.push(`${line}\trealtime.messages changed`);
          }
        }
        expect(wrong).toStrictEqual([]);
        expect(executed).toHaveLength(LIVE_DEFINERS.length * CALLERS.length);
      });

      describeLiveReceive(world);
    },
  );
}
