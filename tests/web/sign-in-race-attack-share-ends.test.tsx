// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: race attack on the sign-in page: a client login's one share revoked or lapsing while its code is checked and rechecked shows the one message, opens nothing and ends the session (#2719, #1999 D4)
//
// Race attack 4 on the sign-in page (#2719, #1999 D4), over the real API
// (`sign-in-page-world.tsx`): a client login whose one share ends while its
// code is checked and rechecked. The share is revoked on another connection,
// or lapses by its own `expires_at`, at points the existing endings proof
// does not hold: while the code is on its way, once the code is accepted but
// before the page reads the upgraded token, and between the recheck and the
// cookie trade; and it lapses at each point that proof revokes at. Expected:
// the one message, nothing opened, the attempt's provider session ended and no
// cookie left.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { racePools, useRacePools } from '../api/sign-in-race-pools.ts';
import { ended, useSignInWorld, world } from '../api/sign-in-world.ts';
import { clientIn, factorFor, giveTheCode } from './sign-in-page-people.ts';
import {
  browser,
  openPage,
  pause,
  person,
  said,
  signInAs,
  stepShown,
  until,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinattackshare');
useRacePools();

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

/** Seconds a lapsing share lives: long enough to reach the code step first. */
const LAPSES_IN = 4;

type Point =
  | 'before the code is given'
  | 'while the code is on its way'
  | 'once the code is accepted, before the page reads it'
  | 'between the code and its recheck'
  | 'between the recheck and the cookie trade'
  | 'between the recheck and the person read';
const HELD: Readonly<
  Record<
    Exclude<Point, 'before the code is given'>,
    readonly [(path: string) => boolean, 'request' | 'answer']
  >
> = {
  'while the code is on its way': [(path) => path === '/api/session/factor', 'request'],
  'once the code is accepted, before the page reads it': [
    (path) => path === '/api/session/factor',
    'answer',
  ],
  'between the code and its recheck': [(path) => path === '/api/session/business', 'request'],
  'between the recheck and the cookie trade': [(path) => path === '/api/session', 'request'],
  'between the recheck and the person read': [
    (path) => path.endsWith('/session/person'),
    'request',
  ],
};
type Ending = 'revoked' | 'lapses';

/** The revocation, committed on another connection holding alpha's audit chain as every ending does. */
async function revoke(grantId: string): Promise<void> {
  await racePools().lookup.transaction(async (execute) => {
    await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
      world.alpha.toLowerCase(),
    ]);
    await execute(
      'update public.grants set revoked_at = clock_timestamp() where business_id = $1 and id = $2',
      [world.alpha, grantId],
    );
  });
}

/** Wait, by the database's clock, until the share's `expires_at` has passed. */
async function lapsed(grantId: string): Promise<void> {
  await until(async () => {
    const rows = await world.db.admin.execute<{ readonly gone: boolean }>(
      'select expires_at <= clock_timestamp() as gone from public.grants where id = $1',
      [grantId],
    );
    if (rows[0]?.gone !== true) await pause(100);
    return rows[0]?.gone === true;
  }, 'the share lapses');
}

const POINTS: readonly Point[] = [
  'before the code is given',
  'while the code is on its way',
  'once the code is accepted, before the page reads it',
  'between the code and its recheck',
  'between the recheck and the cookie trade',
  'between the recheck and the person read',
];
/** What the endings proof already revokes at is lapsed here; the rest both ways. */
const ALREADY_REVOKED: ReadonlySet<Point> = new Set([
  'before the code is given',
  'between the code and its recheck',
  'between the recheck and the person read',
]);
const CASES = POINTS.flatMap((point) =>
  (['revoked', 'lapses'] as const)
    .filter((ending) => ending === 'lapses' || !ALREADY_REVOKED.has(point))
    .map((ending) => [ending, point] as const),
);

describe.skipIf(serverUrl === undefined)('attack 4: the code step racing a share ending', () => {
  it.each(CASES)(
    'a client login’s one share %s %s: the one message, nothing opened, the session ended',
    async (ending: Ending, point: Point) => {
      const who = person();
      const { grantId } = await clientIn(
        'alpha',
        who.subject,
        ending === 'lapses' ? { lapsesIn: LAPSES_IN } : {},
      );
      await factorFor('alpha', who);
      const using = browser([who]);
      const page = await openPage(using);
      pages.push(page);
      await signInAs(page, who);
      await until(() => stepShown(page) === 'code', 'the code step');
      const end = async (): Promise<void> => {
        if (ending === 'revoked') await revoke(grantId);
        else await lapsed(grantId);
      };

      if (point === 'before the code is given') {
        await end();
        await giveTheCode(page);
      } else {
        const at = using.hold(...HELD[point]);
        await giveTheCode(page);
        await at.reached;
        await end();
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
});
