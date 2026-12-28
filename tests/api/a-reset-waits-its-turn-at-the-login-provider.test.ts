// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Reset room (#1037): at most the catalogued number of password resets are with the login provider at once, across businesses and API processes, counted from the reset windows; one more keeps its token, a settled or lapsed window frees its place.
//
// How many resets may be with the login provider at once (#1037): as many as
// `auth.update_user_password` is catalogued for, across every business and every
// API process, counted from the reset windows in the database. One more is told
// to try again and keeps its token.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { AUTH_UPDATE_USER_PASSWORD } from '../../packages/core-connectors/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { gate } from '../support/lock-waits.ts';
import { json } from './c58-sessions-world.ts';
import {
  answerWith,
  freshMember,
  inBravoToo,
  mintToken,
  seen,
  setPassword,
  usePasswordWorld,
  world,
} from './c40-password-set-world.ts';

usePasswordWorld();
const CASE = it.skipIf(serverUrl === undefined);
const MOST = AUTH_UPDATE_USER_PASSWORD.concurrency;
const PASSWORD = 'a waiting reset new password';
const SET = { status: 200, body: { passwordSet: true } };
const FULL = { status: 503, body: { code: 'RESET_UNAVAILABLE' } };

const answered = async (token: string) => {
  const { status, body } = await setPassword(token, PASSWORD);
  return { status, body };
};
const freshToken = async (): Promise<string> =>
  await mintToken((await freshMember('turn')).presented.subject);

/** Windows of other resets, another process's say, open until `ends`. */
async function openWindows(n: number, ends: string): Promise<readonly string[]> {
  const ids = Array.from({ length: n }, () => randomUUID());
  await world.db.admin.execute(
    `insert into ops.subject_resets (id, subject_digest, open_until)
     select id, encode(sha256(convert_to(id::text, 'UTF8')), 'hex'), clock_timestamp() + $2::interval
       from unnest($1::uuid[]) as id`,
    [ids, ends],
  );
  return ids;
}

CASE(
  'one more reset than the provider is catalogued for keeps its token and works later',
  async () => {
    const release = gate();
    const full = gate();
    let held = 0;
    answerWith((request, response) => {
      held += 1;
      if (held === MOST) full.release();
      const id = (request.url ?? '').split('/').at(-1) ?? '';
      void release.promise.then(() =>
        json(200, { id, updated_at: new Date().toISOString() })(request, response),
      );
    });
    const tokens = await Promise.all(Array.from({ length: MOST }, freshToken));
    const last = await freshMember('one-too-many');
    await inBravoToo(last.presented.subject, 'One Too Many');
    const token = await mintToken(last.presented.subject, world.bravo);
    const first = tokens.map((each) => answered(each));
    await full.promise;
    const refused = await answered(token).finally(release.release);
    expect(refused).toEqual(FULL);
    expect(seen).toHaveLength(MOST);
    expect(await Promise.all(first)).toEqual(tokens.map(() => SET));
    expect(await answered(token)).toEqual(SET);
  },
);

CASE('resets another process has in flight count, and stop counting once settled', async () => {
  const ids = await openWindows(MOST, '1 minute');
  const token = await freshToken();
  expect(await answered(token)).toEqual(FULL);
  expect(seen).toEqual([]);
  await world.db.admin.execute(
    'update ops.subject_resets set settled_at = clock_timestamp() where id = any($1::uuid[])',
    [ids],
  );
  expect(await answered(token)).toEqual(SET);
});

CASE('a reset whose process died stops counting at its bound', async () => {
  await openWindows(MOST, '-1 second');
  expect(await answered(await freshToken())).toEqual(SET);
});
