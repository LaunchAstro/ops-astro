// SPDX-License-Identifier: AGPL-3.0-only
//
// #2656: the hosted world the live updates' definers are asked in
// (`restricted-calls-live.ts`). The Realtime shim, an `anon` role and the API
// roles' default execute on new functions are in place before every migration
// runs, as a hosted project has them; then three businesses with live tokens,
// the suite's restricted callers and the migrated catalogue.

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll } from 'vitest';
import { migrate } from '../../packages/core-records/src/tenancy/migrate.ts';
import { createEmptyDatabase } from '../support/fresh-database.ts';
import { liveWorld, minted, topicOf } from '../api/live-publish-world.ts';
import { catalogueFunctions, type CatalogueFunction } from './restricted-calls-catalogue.ts';
import { openCallers, tally, type Callers } from './restricted-calls-callers.ts';
import type { HostedLive } from './restricted-calls-live-receive.ts';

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
-- Keep the provider PUBLIC send ACL: receiver writes must still be refused.
grant execute on function realtime.send(jsonb,text,text,boolean) to public;
alter default privileges in schema public grant execute on functions to anon, authenticated;
`;

/** What the cases read, each set in the enclosing describe's beforeAll. */
export interface LiveState {
  readonly world: () => HostedLive;
  readonly callers: () => Callers;
  readonly functions: () => readonly CatalogueFunction[];
  /** Every call the sweep made, tallied when the describe ends. */
  readonly executed: string[];
}

function held<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('no hosted world');
  return value;
}

/** A database shaped as a hosted project, migrated, with alpha, beta and gamma and Ada's token. */
async function hostedWorld(): Promise<HostedLive> {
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
    return { db, alpha, beta, gamma, ada };
  } catch (error) {
    await db.drop();
    throw error;
  }
}

/** Registers the hosted world's set-up and tear-down in the enclosing describe. */
export function hostedLiveState(): LiveState {
  const state: { world?: HostedLive; callers?: Callers; functions?: readonly CatalogueFunction[] } =
    {};
  const executed: string[] = [];
  beforeAll(async () => {
    const world = await hostedWorld();
    state.world = world;
    state.callers = openCallers(world.db, { own: world.alpha.id, other: world.beta.id });
    state.functions = await catalogueFunctions(world.db.admin);
  }, 240_000);
  afterAll(async () => {
    tally('0020 live hosted', executed);
    await state.callers?.close();
    await state.world?.db.drop();
  });
  return {
    world: () => held(state.world),
    callers: () => held(state.callers),
    functions: () => held(state.functions),
    executed,
  };
}
