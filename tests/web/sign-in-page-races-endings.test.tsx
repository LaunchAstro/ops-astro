// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: a membership or share ended while the sign-in page is between steps shows the one message, opens nothing and ends the session (#2719, #1999 D4)
//
// A person's standing ended while their sign-in is between steps (#2719,
// #1999 D4), over the real API (`sign-in-page-world.tsx`): a member's
// membership, or a client login's one share, ended on another connection
// before the code is given, while the code step waits on the ending's locks,
// between the code and its recheck, and between the recheck and the person
// read. Each shows the one message, opens nothing, and the attempt's provider
// session is ended. The server's own points inside each step are PR 1's
// (`tests/api/sign-in-race-endings.test.ts`).

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { racePools, useRacePools } from '../api/sign-in-race-pools.ts';
import { ended, useSignInWorld, world } from '../api/sign-in-world.ts';
import { clientIn, factorFor, factorMemberIn, giveTheCode } from './sign-in-page-people.ts';
import {
  browser,
  openPage,
  person,
  said,
  signInAs,
  stepShown,
  until,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinpageendings');
// The endings and the lock watch on connections of their own, never the sign-in lookup's.
useRacePools();

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const STANDINGS = {
  'membership ended': async (subject: string) => {
    const personId = await factorMemberIn('alpha', { subject, email: '', password: '' });
    return {
      sql: `update public.memberships set active = false, ended_at = now()
             where business_id = $1 and person_id = $2`,
      values: [world.alpha, personId],
    };
  },
  'share revoked': async (subject: string) => {
    const { grantId } = await clientIn('alpha', subject);
    await factorFor('alpha', { subject, email: '', password: '' });
    return {
      sql: 'update public.grants set revoked_at = clock_timestamp() where business_id = $1 and id = $2',
      values: [world.alpha, grantId],
    };
  },
} as const;

type Point =
  | 'before the code is given'
  | 'while the code step waits on the ending'
  | 'between the code and its recheck'
  | 'between the recheck and the person read';
const POINTS: readonly Point[] = [
  'before the code is given',
  'while the code step waits on the ending',
  'between the code and its recheck',
  'between the recheck and the person read',
];

/** The ending, committed on another connection holding alpha's audit chain as every ending does. */
async function endNow(ending: { sql: string; values: readonly unknown[] }): Promise<void> {
  await racePools().lookup.transaction(async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      world.alpha.toLowerCase(),
    ]);
    await execute(ending.sql, ending.values);
  });
}

const nothing = (): void => {};

/** The ending's transaction held open until `commit`, its locks taken. */
function endingHeld(ending: { sql: string; values: readonly unknown[] }) {
  let commit = nothing;
  let locked = nothing;
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const done = racePools().lookup.transaction(async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      world.alpha.toLowerCase(),
    ]);
    await execute(ending.sql, ending.values);
    locked();
    await new Promise<void>((resolve) => {
      commit = resolve;
    });
  });
  return { isLocked, commit: () => commit(), done };
}

/** True once some session waits on an advisory lock: the code step, waiting on the ending. */
async function aStepWaits(): Promise<boolean> {
  const rows = await racePools().lookup.execute<{ readonly n: number }>(
    "select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted",
  );
  return (rows[0]?.n ?? 0) > 0;
}

const CASES = Object.keys(STANDINGS).flatMap((standing) =>
  POINTS.map((point) => [standing as keyof typeof STANDINGS, point] as const),
);

describe.skipIf(serverUrl === undefined)(
  'a standing ended while the sign-in is between steps',
  () => {
    it.each(CASES)(
      '%s %s: the one message, nothing opened, the session ended',
      async (standing, point) => {
        const who = person();
        const ending = await STANDINGS[standing](who.subject);
        const using = browser([who]);
        const page = await openPage(using);
        pages.push(page);
        await signInAs(page, who);
        await until(() => stepShown(page) === 'code', 'the code step');

        if (point === 'before the code is given') {
          await endNow(ending);
          await giveTheCode(page);
        } else if (point === 'while the code step waits on the ending') {
          const held = endingHeld(ending);
          await held.isLocked;
          await giveTheCode(page);
          await until(aStepWaits, 'the code step waits on the ending');
          held.commit();
          await held.done;
        } else {
          const at =
            point === 'between the code and its recheck'
              ? using.hold((path) => path === '/api/session/business', 'request')
              : using.hold((path) => path.endsWith('/session/person'), 'request');
          await giveTheCode(page);
          await at.reached;
          await endNow(ending);
          at.release();
        }

        await until(() => said(page) !== null, 'the refusal is shown');
        expect(said(page)).toBe('Invalid login credentials');
        expect(stepShown(page)).toBe('credentials');
        expect(page.landed).toEqual([]);
        await until(
          async () => await ended(using.grants[0]?.sessionId ?? ''),
          'the provider session is ended',
        );
        await until(() => using.jar.size === 0, 'no session cookie is left');
      },
    );
  },
);
