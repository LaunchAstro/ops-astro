// SPDX-License-Identifier: AGPL-3.0-only
//
// The pools and stops the sign-in race files share (#2717): the API over
// pools of its own (four connections each), the sign-in login with hooks at
// its lookup and its ending, and a barrier where requests meet.

import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect } from 'vitest';
import type { SignInLookup } from '../../packages/core-records/src/identity/sign-in.ts';
import {
  connect,
  connectAsAdmin,
  type AdminConnection,
  type Database,
} from '../../packages/core-records/src/tenancy/database.ts';
import { serverUrl } from '../acceptance/world.ts';
import { gate } from '../support/lock-waits.ts';
import { build, OWN_PAGES, post, seen, signals, world, type Posted } from './sign-in-world.ts';

export const LOGOUT = 'POST /logout?scope=local';
const TWO = 'login-in-two-businesses';

let appPool: Database;
let lookupPool: AdminConnection;

/** The race files' pools: the app role's and the owner's, four connections each. */
export function racePools(): { readonly app: Database; readonly lookup: AdminConnection } {
  return { app: appPool, lookup: lookupPool };
}

/** The race files' own pools, opened once the world is (call after `useSignInWorld`). */
export function useRacePools(): void {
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
}

export interface Hooks {
  /** After the lookup's transaction commits, before anything else of that request. */
  readonly afterLookup?: () => Promise<void>;
  /** Inside the ending's transaction, before it takes the session's key. */
  readonly atEnding?: () => Promise<void>;
  /** Whether this ending's transaction fails (an outage after the lookup answered). */
  readonly endingFails?: () => boolean;
}

/** The sign-in login over its own pool, with `hooks` at the lookup and the ending. */
export function lookupWith(hooks: Hooks): SignInLookup {
  return {
    async transaction(run, options) {
      const seenKind: { kind: 'lookup' | 'ending' | 'other' } = { kind: 'other' };
      const result = await lookupPool.transaction(async (own) => {
        const execute = async (text: string, parameters?: readonly unknown[]): Promise<unknown> => {
          if (text.includes('pg_advisory_xact_lock')) {
            seenKind.kind = 'ending';
            if (hooks.endingFails?.() === true) throw new Error('the sign-in login dropped');
            await hooks.atEnding?.();
          }
          if (text.includes('sign_in_businesses')) seenKind.kind = 'lookup';
          return await own(text, parameters);
        };
        return await run(execute as AdminConnection['execute']);
      }, options);
      if (seenKind.kind === 'lookup') await hooks.afterLookup?.();
      return result;
    },
  };
}

/** Holds each arrival until `count` have arrived (or three seconds pass). */
export function barrier(count: number): { readonly arrive: () => Promise<void>; arrived: number } {
  const all = gate();
  const state = {
    arrived: 0,
    async arrive(): Promise<void> {
      state.arrived += 1;
      if (state.arrived >= count) all.release();
      await Promise.race([all.promise, delay(3000)]);
    },
  };
  return state;
}

export const plain = (): ReturnType<typeof build> => build(lookupPool, appPool);
export const via = (hooks: Hooks): ReturnType<typeof build> => build(lookupWith(hooks), appPool);

export const refusalText = async (): Promise<string> =>
  (await post('business', undefined, {}, OWN_PAGES, '', plain())).text;

export const logouts = (): number => seen.filter((each) => each.route === LOGOUT).length;
export const twoSignals = (): number => signals.filter((each) => String(each.kind) === TWO).length;

export function noServerError(answers: readonly Posted[]): void {
  for (const [index, answer] of answers.entries()) {
    expect(answer.status, `answer ${index}: ${answer.text}`).toBeLessThan(500);
  }
}
