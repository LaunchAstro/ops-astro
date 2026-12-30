// SPDX-License-Identifier: AGPL-3.0-only
//
// #2656: the live updates' eight security definer functions
// (20261207100000_live_realtime_publish, #1277) at the full schema, on a
// database standing where a hosted project stands. The suite's own world is
// plain Postgres, where the migration grants nothing and the API roles do not
// exist; here the Realtime shim, an `anon` role and the API roles' default
// execute on new functions (as a hosted project grants it, the reason the
// migration revokes by name) are in place before every migration runs
// (`restricted-calls-live-world.ts`).
//
// Each definer is called as the API roles, the receiver, the provider fixture
// owner and each of the suite's restricted callers. Only
// `ops_live_may_receive(text)` runs, and only for ops_astro_live_receiver; nothing is
// sent. The receive check is then asked, as ops_astro_live_receiver, for every scope a
// caller must not hear (`restricted-calls-live-receive.ts`).
//
// Registered through `tests/tenancy/restricted-calls.test.ts`, after its own cases.

import { READ_DOMAIN_DEFINERS, readDomainCall } from './restricted-calls-read-domains.ts';
import { describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { topicOf } from '../api/live-publish-world.ts';
import { describeOutcome } from './restricted-calls-cases.ts';
import { fingerprint, type CallerName } from './restricted-calls-callers.ts';
import { describeLiveReceive, runAs } from './restricted-calls-live-receive.ts';
import { hostedLiveState, type LiveState } from './restricted-calls-live-world.ts';

/** The eight, each with why it is a definer, what fires it and its pinned path. */
export const LIVE_DEFINERS: readonly {
  readonly signature: string;
  readonly reason: string;
  readonly firedBy: readonly string[];
  readonly path: string;
}[] = [
  ...READ_DOMAIN_DEFINERS,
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
    signature: 'live_timing_changed()',
    reason:
      'a timer moved: its person, and each owner and admin, on their own topics (#3655, #3660)',
    firedBy: ['public.time_entries insert update'],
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

/** The suite's restricted callers and the roles in the hosted fixture. */
const CALLERS: readonly (
  CallerName | 'anon' | 'authenticated' | 'ops_astro_live_receiver' | 'supabase_realtime_admin'
)[] = [
  'login in the wrapper, own tenant',
  'login in the wrapper, other tenant',
  'login outside the wrapper',
  'application group outside the wrapper',
  'outsider in the wrapper',
  'outsider outside the wrapper',
  'worker',
  'anon',
  'authenticated',
  'ops_astro_live_receiver',
  'supabase_realtime_admin',
];

/** The policies on `realtime.messages`, each with whether it names the receive check, read or write. */
const POLICIES = `select policyname as name, array_to_string(roles, ',') as roles, cmd,
                        coalesce(qual, '') || ' ' || coalesce(with_check, '') like '%ops_live_may_receive%' as live
                   from pg_policies where schemaname = 'realtime' and tablename = 'messages'
                  order by 1`;

const serverUrl = databaseUrlFromEnvironment();

/** The eight's catalogue: definers, fired as named, paths pinned. */
function itHoldsTheEight(state: LiveState): void {
  it('holds the eight as definers, each fired as named and its search path pinned', () => {
    const found = LIVE_DEFINERS.map(({ signature }) => {
      const fn = state.functions().find((each) => each.signature === signature);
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
}

/** Execute on the eight, past the hosted default. */
function itGrantsTheReceiveCheckAlone(state: LiveState): void {
  it('grants execute on the eight to ops_astro_live_receiver for the receive check alone, past the hosted default', async () => {
    const { db } = state.world();
    await db.admin.execute(
      'create function public.rc_live_control() returns int language sql as $$ select 1 $$',
    );
    try {
      const rows = await db.admin.execute<{ fn: string; role: string; may: boolean }>(
        `select f.fn, r.role, has_function_privilege(r.role, f.fn, 'execute') as may
         from unnest($1::text[]) as f(fn), unnest(array['anon', 'authenticated', 'ops_astro_live_receiver', 'supabase_realtime_admin']) as r(role)
        order by 1, 2`,
        [[...LIVE_DEFINERS.map((one) => `public.${one.signature}`), 'public.rc_live_control()']],
      );
      const may = rows.filter((row) => row.may).map((row) => `${row.fn} ${row.role}`);
      // The control retains PostgreSQL's PUBLIC execute default, so every role can run it.
      // The migrated application helpers above have that default revoked.
      expect(may).toStrictEqual([
        'public.ops_live_may_receive(text) ops_astro_live_receiver',
        'public.rc_live_control() anon',
        'public.rc_live_control() authenticated',
        'public.rc_live_control() ops_astro_live_receiver',
        'public.rc_live_control() supabase_realtime_admin',
      ]);
    } finally {
      await db.admin.execute('drop function public.rc_live_control()');
    }
  });
}

/** The receive policies on `realtime.messages`. */
function itReadsTheReceivePolicies(state: LiveState): void {
  it('lets only ops_astro_live_receiver hear through the receive policy, and no policy there serves anon', async () => {
    const policies = await state.world().db.admin.execute<{
      name: string;
      roles: string;
      cmd: string;
      live: boolean;
    }>(POLICIES);
    expect(policies.filter((one) => one.live)).toStrictEqual([
      { name: 'ops_live_receive', roles: 'ops_astro_live_receiver', cmd: 'SELECT', live: true },
    ]);
    expect(
      policies.filter((one) =>
        one.roles.split(',').some((role) => role === 'anon' || role === 'public'),
      ),
    ).toStrictEqual([]);
  });

  // Sol S2658-1: a policy naming the check in its write condition counts too.
  it('reads a policy that names the receive check in its write condition', async () => {
    const seen = await state
      .world()
      .db.admin.transaction(async (execute) => {
        await execute(`create policy planted_live_insert on realtime.messages for insert
                         to authenticated with check (public.ops_live_may_receive(topic))`);
        const rows = await execute<{ name: string; live: boolean }>(POLICIES);
        throw Object.assign(new Error('planted'), { rows });
      })
      .catch((error: { rows?: readonly { name: string; live: boolean }[] }) => error.rows ?? []);
    expect(seen.filter((one) => one.live).map((one) => one.name)).toStrictEqual([
      'ops_live_receive',
      'planted_live_insert',
    ]);
  });
}

/** Each of the eight, called as every caller. */
function itCallsEachAsEveryCaller(state: LiveState): void {
  it('calls each of the eight as every caller: only the receive check runs, for ops_astro_live_receiver, and nothing is sent', async () => {
    const { db, alpha, beta, ada } = state.world();
    const { executed } = state;
    const wrong: string[] = [];
    const call = (signature: string): string =>
      signature === 'ops_live_emit(text,text)'
        ? `select public.ops_live_emit('${topicOf(beta.id, 'board')}', 'changed')`
        : signature === 'ops_live_may_receive(text)'
          ? `select public.ops_live_may_receive('${topicOf(alpha.id, 'board')}')`
          : readDomainCall(signature);
    for (const { signature } of LIVE_DEFINERS) {
      for (const caller of CALLERS) {
        // oxlint-disable-next-line no-await-in-loop -- one call at a time, each against the state the last left
        const before = await fingerprint(db.admin, 'realtime.messages');
        const outcome =
          caller === 'anon' ||
          caller === 'authenticated' ||
          caller === 'ops_astro_live_receiver' ||
          caller === 'supabase_realtime_admin'
            ? // oxlint-disable-next-line no-await-in-loop
              (await runAs(db, caller, ada, call(signature))).outcome
            : // oxlint-disable-next-line no-await-in-loop
              await state.callers().call(caller, call(signature));
        // oxlint-disable-next-line no-await-in-loop
        const after = await fingerprint(db.admin, 'realtime.messages');
        const expected =
          signature === 'ops_live_may_receive(text)' && caller === 'ops_astro_live_receiver'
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
}

export function describeLiveDefiners(): void {
  describe.skipIf(serverUrl === undefined)(
    "#2656: the live updates' eight definers, hosted",
    () => {
      const state = hostedLiveState();
      itHoldsTheEight(state);
      itGrantsTheReceiveCheckAlone(state);
      itReadsTheReceivePolicies(state);
      itCallsEachAsEveryCaller(state);
      describeLiveReceive(state.world);
      refusesReceiverWrites(state);
    },
  );
}

function refusesReceiverWrites(state: LiveState): void {
  it('cannot insert or publish even while PUBLIC retains EXECUTE on send', async () => {
    const { db, alpha, ada } = state.world();
    const before = await fingerprint(db.admin, 'realtime.messages');
    const send = await runAs(
      db,
      'ops_astro_live_receiver',
      ada,
      `select realtime.send('{}', 'changed', '${topicOf(alpha.id, 'board')}', true)`,
    );
    // The provider catches failed inserts as warnings. A void result is not
    // proof of publication: compare the durable message store as well.
    expect(describeOutcome(send.outcome)).toBe('rows 1');
    expect(await fingerprint(db.admin, 'realtime.messages')).toBe(before);
    const insert = await runAs(
      db,
      'ops_astro_live_receiver',
      ada,
      `insert into realtime.messages(topic,extension,event,payload,private)
       values ('${topicOf(alpha.id, 'board')}', 'broadcast', 'changed', '{}', true)`,
    );
    expect(describeOutcome(insert.outcome)).toBe('denied');
    expect(await fingerprint(db.admin, 'realtime.messages')).toBe(before);
  });
}
